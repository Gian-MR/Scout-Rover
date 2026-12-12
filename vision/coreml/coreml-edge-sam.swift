import Accelerate
import CoreGraphics
import CoreML
import Foundation
import ImageIO

struct EdgeSAM {
    private let encoder: MLModel
    private let decoder: MLModel
    private let backgroundDecoder: MLModel
    private let imageSize = 1024
    private let maskSize = 256

    init(encoderURL: URL, decoderURL: URL) throws {
        let config = MLModelConfiguration()
        config.computeUnits = .all
        encoder = try MLModel(contentsOf: encoderURL, configuration: config)
        decoder = try MLModel(contentsOf: decoderURL, configuration: config)
        // Keep the extra background prompt shape off the regular decoder instance.
        backgroundDecoder = try MLModel(contentsOf: decoderURL, configuration: config)
    }

    func predict(imageData: Data, prompt: [Float]) throws -> (width: Int, height: Int, pixels: Data) {
        let tensor = try imageTensor(imageData)
        let encoded = try encoder.prediction(from: MLDictionaryFeatureProvider(dictionary: ["image": tensor]))
        guard let embedding = encoded.featureValue(for: "image_embeddings")?.multiArrayValue else {
            throw VisionError.missingOutput
        }
        let box = (prompt[0], prompt[1], prompt[2], prompt[3])
        let (left, top, right, bottom) = box
        let width = right - left, height = bottom - top
        let middleX = (left + right) / 2, middleY = (top + bottom) / 2
        let smooth = smoothBackdrop(tensor, box)
        // Background prompts stay outside the detector box to avoid cutting thin, visible tires.
        let background = [
            (left - width * 0.04, middleY), (right + width * 0.04, middleY),
            (middleX, top - height * 0.04), (middleX, bottom + height * 0.04),
        ]
        let nearby = background.filter { (0..<1).contains($0.0) && (0..<1).contains($0.1) }
        let coordinates = smooth ? prompt + nearby.flatMap { [$0.0, $0.1] } : prompt
        let pointCount = NSNumber(value: coordinates.count / 2)
        let coords = try MLMultiArray(shape: [1, pointCount, 2], dataType: .float32)
        let labels = try MLMultiArray(shape: [1, pointCount], dataType: .float32)
        labels[0] = 2 // Top-left box corner
        labels[1] = 3 // Bottom-right box corner
        for point in 0..<pointCount.intValue {
            let x = coordinates[point * 2], y = coordinates[point * 2 + 1]
            coords[point * 2] = NSNumber(value: x * Float(imageSize))
            coords[point * 2 + 1] = NSNumber(value: y * Float(imageSize))
            if point >= 2 {
                let wheel = point < prompt.count / 2 && (!smooth || !looksLikeReflection(tensor, x: x, y: y))
                labels[point] = wheel ? 1 : 0
            }
        }
        let result = try (smooth ? backgroundDecoder : decoder).prediction(from: MLDictionaryFeatureProvider(dictionary: [
            "image_embeddings": embedding, "point_coords": coords, "point_labels": labels
        ]))
        guard let output = result.featureValue(for: "masks")?.multiArrayValue,
              let scores = result.featureValue(for: "scores")?.multiArrayValue,
              output.dataType == .float32,
              output.shape.map(\.intValue) == [1, scores.count, maskSize, maskSize] else {
            throw VisionError.missingOutput
        }
        return selectMask(output, scores: scores, box: box, threshold: smooth ? 1 : 0)
    }

    private func selectMask(_ output: MLMultiArray, scores: MLMultiArray, box: (Float, Float, Float, Float),
                            threshold: Float) -> (width: Int, height: Int, pixels: Data) {
        let strides = output.strides.map(\.intValue)
        let logits = output.dataPointer.assumingMemoryBound(to: Float.self)
        let left = Int(box.0 * Float(maskSize)), top = Int(box.1 * Float(maskSize))
        let right = Int(box.2 * Float(maskSize)), bottom = Int(box.3 * Float(maskSize))
        let boxArea = (right - left) * (bottom - top)
        var selected: [Float] = Array(repeating: 0, count: maskSize * maskSize)
        var best: Float = 0
        for candidate in 0..<scores.count {
            var mask = selected
            var area = 0, inside = 0
            for y in 0..<maskSize {
                for x in 0..<maskSize {
                    let value = logits[candidate * strides[1] + y * strides[2] + x * strides[3]] > threshold
                    mask[y * maskSize + x] = value ? 1 : 0
                    if value {
                        area += 1
                        if x >= left && x < right && y >= top && y < bottom { inside += 1 }
                    }
                }
            }
            guard area > 0 else { continue }
            let overlap = Float(inside) / Float(boxArea + area - inside)
            let rank = overlap * max(0, min(1, scores[candidate].floatValue))
            if rank > best {
                best = rank
                selected = mask
            }
        }
        return (maskSize, maskSize, selected.withUnsafeBytes { Data($0) })
    }

    private func color(_ buffer: UnsafePointer<Float>, x: Int, y: Int) -> SIMD3<Float> {
        let index = (4 * y + 2) * imageSize + 4 * x + 2
        let plane = imageSize * imageSize
        return SIMD3(buffer[index] * 58.395 + 123.675,
                     buffer[index + plane] * 57.12 + 116.28,
                     buffer[index + 2 * plane] * 57.375 + 103.53)
    }

    private func luma(_ color: SIMD3<Float>) -> Float { (color.x + 2 * color.y + color.z) / 4 }

    private func smoothBackdrop(_ tensor: MLMultiArray, _ box: (Float, Float, Float, Float)) -> Bool {
        let (left, top, right, bottom) = box
        let width = right - left, height = bottom - top
        let middleX = (left + right) / 2, middleY = (top + bottom) / 2
        let buffer = UnsafePointer(tensor.dataPointer.assumingMemoryBound(to: Float.self))
        var gradients: [Float] = []
        func inspect(_ x: Float, _ y: Float) {
            let cx = Int(x * Float(maskSize)), cy = Int(y * Float(maskSize))
            guard (9..<246).contains(cx), (9..<246).contains(cy) else { return }
            var brightness: Float = 0, texture: Float = 0
            for row in stride(from: cy - 6, through: cy + 6, by: 2) {
                for col in stride(from: cx - 6, through: cx + 6, by: 2) {
                    let center = luma(color(buffer, x: col, y: row))
                    brightness += center
                    texture += abs(center - luma(color(buffer, x: col + 2, y: row)))
                    texture += abs(center - luma(color(buffer, x: col, y: row + 2)))
                }
            }
            if brightness > 40 * 49 { gradients.append(texture / 49) }
        }
        for offset: Float in [-0.24, 0, 0.24] {
            inspect(middleX + offset * width, top - 0.055 * height)
            inspect(middleX + offset * width, bottom + 0.055 * height)
            inspect(left - 0.055 * width, middleY + offset * height)
            inspect(right + 0.055 * width, middleY + offset * height)
        }
        guard gradients.count >= 6 else { return false }
        gradients.sort()
        return gradients[gradients.count / 2] < 18
    }

    private func looksLikeReflection(_ tensor: MLMultiArray, x: Float, y: Float) -> Bool {
        let cx = Int(x * Float(maskSize)), cy = Int(y * Float(maskSize))
        guard (5..<251).contains(cx), (5..<251).contains(cy) else { return false }
        let buffer = UnsafePointer(tensor.dataPointer.assumingMemoryBound(to: Float.self))
        var sum: Float = 0, square: Float = 0, chroma: Float = 0
        for dy in -4...4 {
            for dx in -4...4 {
                let c = color(buffer, x: cx + dx, y: cy + dy)
                let g = luma(c)
                sum += g
                square += g * g
                chroma += max(c.x, c.y, c.z) - min(c.x, c.y, c.z)
            }
        }
        let mean = sum / 81, saturation = chroma / 81
        return mean >= 38 && mean <= 72 && saturation >= 7 && saturation <= 21 && square / 81 - mean * mean <= 65
    }

    private func imageTensor(_ data: Data) throws -> MLMultiArray {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              let context = CGContext(data: nil, width: imageSize, height: imageSize,
                                      bitsPerComponent: 8, bytesPerRow: imageSize * 4,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
              let pixels = context.data else { throw VisionError.invalidImage }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: imageSize, height: imageSize))

        let size = NSNumber(value: imageSize)
        let tensor = try MLMultiArray(shape: [1, 3, size, size], dataType: .float32)
        let rgb = pixels.assumingMemoryBound(to: UInt8.self)
        let values = tensor.dataPointer.assumingMemoryBound(to: Float.self)
        let plane = imageSize * imageSize
        let mean: [Float] = [123.675, 116.28, 103.53]
        let deviation: [Float] = [58.395, 57.12, 57.375]
        for channel in 0..<3 {
            let output = values.advanced(by: channel * plane)
            vDSP_vfltu8(rgb.advanced(by: channel), 4, output, 1, vDSP_Length(plane))
            var offset = -mean[channel] / deviation[channel]
            var scale = 1 / deviation[channel]
            vDSP_vsmsa(output, 1, &scale, &offset, output, 1, vDSP_Length(plane))
        }
        return tensor
    }
}
