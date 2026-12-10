import Accelerate
import CoreGraphics
import CoreML
import Foundation
import ImageIO

struct MobileSAM {
    private struct PromptWeights: Decodable {
        let gaussianMatrix: [[Float]]
        let pointEmbeddings: [[Float]]
        let noMaskEmbed: [Float]
    }

    private let encoder: MLModel
    private let decoder: MLModel
    private let weights: PromptWeights
    private let densePrompt: MLMultiArray
    private let imageSize = 1024
    private let maskSize = 256

    init(encoderURL: URL, decoderURL: URL, weightsURL: URL) throws {
        let configuration = MLModelConfiguration()
        configuration.computeUnits = .all
        encoder = try MLModel(contentsOf: encoderURL, configuration: configuration)
        decoder = try MLModel(contentsOf: decoderURL, configuration: configuration)
        let json = JSONDecoder()
        json.keyDecodingStrategy = .convertFromSnakeCase
        weights = try json.decode(PromptWeights.self, from: Data(contentsOf: weightsURL))
        guard weights.gaussianMatrix.count == 2,
              weights.gaussianMatrix.allSatisfy({ $0.count == 128 }),
              weights.pointEmbeddings.count == 4,
              weights.pointEmbeddings.allSatisfy({ $0.count == 256 }),
              weights.noMaskEmbed.count == 256 else { throw VisionError.unsupportedModel }
        densePrompt = try MLMultiArray(shape: [1, 256, 64, 64], dataType: .float32)
        let dense = densePrompt.dataPointer.assumingMemoryBound(to: Float.self)
        for (channel, value) in weights.noMaskEmbed.enumerated() {
            dense.advanced(by: channel * 4096).initialize(repeating: value, count: 4096)
        }
    }

    func predict(imageData: Data, box: [Float], wheels: [SIMD2<Float>]) throws
        -> (width: Int, height: Int, pixels: Data) {
        let bounds = MaskBounds(box: box, size: maskSize)
        let input = try MLDictionaryFeatureProvider(dictionary: ["image": imageTensor(imageData)])
        let encoded = try encoder.prediction(from: input)
        guard let embedding = encoded.featureValue(for: "image_embeddings")?.multiArrayValue else {
            throw VisionError.missingOutput
        }
        let center = SIMD2((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
        let body = try decode(embedding: embedding, point: center)
        var pixels = bestMask(body.masks, scores: body.scores, bounds: bounds)
        // Keep a reliable body as the anchor. Every wheel prompt reuses the same image embedding.
        if pixels.contains(1) {
            for point in wheels {
                let x = min(maskSize - 1, Int(point.x * Float(maskSize)))
                let y = min(maskSize - 1, Int(point.y * Float(maskSize)))
                guard bounds.contains(x, y) else { continue }
                let wheel = try decode(embedding: embedding, point: point)
                for index in wheelRegion(wheel.masks, scores: wheel.scores, x: x, y: y,
                                         bounds: bounds, existing: pixels) {
                    pixels[index] = 1
                }
            }
        }
        return (maskSize, maskSize, pixels.withUnsafeBytes { Data($0) })
    }

    private func decode(embedding: MLMultiArray, point: SIMD2<Float>) throws
        -> (masks: MLMultiArray, scores: MLMultiArray) {
        let prompt = try pointPrompt(x: point.x, y: point.y)
        let features = try MLDictionaryFeatureProvider(dictionary: [
            "image_embeddings": embedding,
            "sparse_embeddings": prompt,
            "dense_embeddings": densePrompt,
        ])
        let prediction = try decoder.prediction(from: features)
        guard let masks = prediction.featureValue(for: "masks")?.multiArrayValue,
              masks.shape.map(\.intValue) == [1, 3, maskSize, maskSize],
              let scores = prediction.featureValue(for: "iou_predictions")?.multiArrayValue,
              scores.count == 3 else { throw VisionError.missingOutput }

        return (masks, scores)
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

    private func pointPrompt(x: Float, y: Float) throws -> MLMultiArray {
        // This decoder exposes a single prompt token. The box center is a positive point.
        let prompt = try MLMultiArray(shape: [1, 1, 256], dataType: .float32)
        let values = prompt.dataPointer.assumingMemoryBound(to: Float.self)
        let pixelOffset = 1 / Float(imageSize)
        for index in 0..<128 {
            let phase = 2 * Float.pi * (
                (2 * x - 1 + pixelOffset) * weights.gaussianMatrix[0][index] +
                (2 * y - 1 + pixelOffset) * weights.gaussianMatrix[1][index]
            )
            values[index] = sin(phase) + weights.pointEmbeddings[1][index]
            values[index + 128] = cos(phase) + weights.pointEmbeddings[1][index + 128]
        }
        return prompt
    }

    private struct MaskBounds {
        let left: Int
        let top: Int
        let right: Int
        let bottom: Int
        var width: Int { right - left }
        var height: Int { bottom - top }
        var area: Int { width * height }

        init(box: [Float], size: Int) {
            left = Int((box[0] * Float(size)).rounded(.down))
            top = Int((box[1] * Float(size)).rounded(.down))
            right = Int((box[2] * Float(size)).rounded(.up))
            bottom = Int((box[3] * Float(size)).rounded(.up))
        }

        func contains(_ x: Int, _ y: Int) -> Bool {
            x >= left && x < right && y >= top && y < bottom
        }
    }

    private func bestMask(_ masks: MLMultiArray, scores: MLMultiArray, bounds: MaskBounds) -> [Float] {
        let strides = masks.strides.map(\.intValue)
        let logits = masks.dataPointer.assumingMemoryBound(to: Float.self)
        var best = [Float](repeating: 0, count: maskSize * maskSize)
        var pixels = best
        var bestScore: Float = 0
        for index in 0..<3 {
            var intersection = 0
            var area = 0
            for y in 0..<maskSize {
                for x in 0..<maskSize {
                    let active = logits[index * strides[1] + y * strides[2] + x * strides[3]] > 0
                    pixels[y * maskSize + x] = active ? 1 : 0
                    if active {
                        area += 1
                        if bounds.contains(x, y) { intersection += 1 }
                    }
                }
            }
            let overlap = Float(intersection) / Float(area + bounds.area - intersection)
            guard overlap >= 0.15 else { continue }
            let score = overlap * max(0, min(1, scores[index].floatValue))
            if score > bestScore {
                bestScore = score
                best = pixels
            }
        }
        return best
    }

    private func wheelRegion(_ masks: MLMultiArray, scores: MLMultiArray, x: Int, y: Int,
                             bounds: MaskBounds, existing: [Float]) -> [Int] {
        let strides = masks.strides.map(\.intValue)
        let logits = masks.dataPointer.assumingMemoryBound(to: Float.self)
        let seed = y * maskSize + x
        let minimumArea = max(6, bounds.area / 160)
        let maximumArea = bounds.area / 4
        var best: [Int] = []
        var bestScore: Float = 0
        for candidate in 0..<3 {
            let confidence = scores[candidate].floatValue
            guard confidence >= 0.5 else { continue }
            let candidateLogits = logits.advanced(by: candidate * strides[1])
            func foreground(_ index: Int) -> Bool {
                candidateLogits[index / maskSize * strides[2] + index % maskSize * strides[3]] > 0
            }
            guard foreground(seed) else { continue }
            var visited = [Bool](repeating: false, count: maskSize * maskSize)
            var region = [seed]
            visited[seed] = true
            var cursor = 0
            var inside = 0
            var novel = 0
            var minX = x, maxX = x, minY = y, maxY = y
            func visit(_ neighbor: Int) {
                guard !visited[neighbor], foreground(neighbor) else { return }
                visited[neighbor] = true
                region.append(neighbor)
            }
            while cursor < region.count && region.count <= maximumArea {
                let index = region[cursor]
                cursor += 1
                let column = index % maskSize
                let row = index / maskSize
                minX = min(minX, column)
                maxX = max(maxX, column)
                minY = min(minY, row)
                maxY = max(maxY, row)
                if bounds.contains(column, row) { inside += 1 }
                if existing[index] == 0 { novel += 1 }
                if column > 0 { visit(index - 1) }
                if column + 1 < maskSize { visit(index + 1) }
                if row > 0 { visit(index - maskSize) }
                if row + 1 < maskSize { visit(index + maskSize) }
            }
            // Reject floor, reflections, and whole-car responses to an individual wheel prompt.
            guard region.count >= minimumArea, region.count <= maximumArea,
                  10 * inside >= 8 * region.count, 4 * novel >= region.count,
                  2 * (maxX - minX) <= bounds.width, 2 * (maxY - minY) <= bounds.height else { continue }
            let score = confidence * sqrt(Float(region.count))
            if score > bestScore {
                best = region
                bestScore = score
            }
        }
        return best
    }
}
