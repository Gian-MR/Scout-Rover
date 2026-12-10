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

    func predict(imageData: Data, box: [Float]) throws -> (width: Int, height: Int, pixels: Data) {
        let input = try MLDictionaryFeatureProvider(dictionary: ["image": imageTensor(imageData)])
        let encoded = try encoder.prediction(from: input)
        guard let embedding = encoded.featureValue(for: "image_embeddings")?.multiArrayValue else {
            throw VisionError.missingOutput
        }
        let prompt = try pointPrompt(x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2)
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

        let pixels = bestMask(masks, scores: scores, box: box)
        return (maskSize, maskSize, pixels.withUnsafeBytes { Data($0) })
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

    private func bestMask(_ masks: MLMultiArray, scores: MLMultiArray, box: [Float]) -> [Float] {
        let left = Int((box[0] * Float(maskSize)).rounded(.down))
        let top = Int((box[1] * Float(maskSize)).rounded(.down))
        let right = Int((box[2] * Float(maskSize)).rounded(.up))
        let bottom = Int((box[3] * Float(maskSize)).rounded(.up))
        let boxArea = (right - left) * (bottom - top)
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
                        if x >= left && x < right && y >= top && y < bottom { intersection += 1 }
                    }
                }
            }
            let overlap = Float(intersection) / Float(area + boxArea - intersection)
            guard overlap >= 0.15 else { continue }
            let score = overlap * max(0, min(1, scores[index].floatValue))
            if score > bestScore {
                bestScore = score
                best = pixels
            }
        }
        return best
    }
}
