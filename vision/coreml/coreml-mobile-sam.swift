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
        let (tensor, luminance) = try imageTensor(imageData)
        let input = try MLDictionaryFeatureProvider(dictionary: ["image": tensor])
        let encoded = try encoder.prediction(from: input)
        guard let embedding = encoded.featureValue(for: "image_embeddings")?.multiArrayValue else {
            throw VisionError.missingOutput
        }
        let center = SIMD2((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
        let body = try decode(embedding: embedding, point: center)
        var pixels = bestMask(body.masks, scores: body.scores, bounds: bounds)
        if !pixels.contains(1) {
            // A center prompt can hit a gap between the body and the wing on low-angle views.
            let dx = (box[2] - box[0]) * 0.19
            let dy = (box[3] - box[1]) * 0.19
            for offset in [SIMD2(0, -dy), SIMD2(0, dy), SIMD2(-dx, 0), SIMD2(dx, 0)] {
                let alternate = try decode(embedding: embedding, point: center + offset)
                pixels = bestMask(alternate.masks, scores: alternate.scores, bounds: bounds)
                if pixels.contains(1) { break }
            }
        }
        if pixels.contains(1) {
            let bodyDistance = distances(pixels.map { $0 == 1 })
            let lanes = WheelLanes(wheels, bodyAxis: dominantBodyAxis(pixels, bounds: bounds))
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
            try recoverUncoveredWheels(embedding: embedding, luminance: luminance, bounds: bounds,
                                       bodyDistance: bodyDistance, lanes: lanes, pixels: &pixels)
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

    private func imageTensor(_ data: Data) throws -> (MLMultiArray, [UInt8]) {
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
        let step = imageSize / maskSize
        var luminance = [UInt8](repeating: 0, count: maskSize * maskSize)
        for y in 0..<maskSize {
            let row = (y * step + step / 2) * imageSize
            for x in 0..<maskSize {
                let offset = 4 * (row + x * step + step / 2)
                luminance[y * maskSize + x] = UInt8(
                    (Int(rgb[offset]) + 2 * Int(rgb[offset + 1]) + Int(rgb[offset + 2])) / 4
                )
            }
        }
        return (tensor, luminance)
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

    private func distances(_ seeds: [Bool]) -> [Int] {
        var distance = seeds.map { $0 ? 0 : maskSize * 2 }
        for y in 0..<maskSize {
            for x in 0..<maskSize {
                let i = y * maskSize + x
                if x > 0 { distance[i] = min(distance[i], distance[i - 1] + 1) }
                if y > 0 { distance[i] = min(distance[i], distance[i - maskSize] + 1) }
            }
        }
        for y in (0..<maskSize).reversed() {
            for x in (0..<maskSize).reversed() {
                let i = y * maskSize + x
                if x + 1 < maskSize { distance[i] = min(distance[i], distance[i + 1] + 1) }
                if y + 1 < maskSize { distance[i] = min(distance[i], distance[i + maskSize] + 1) }
            }
        }
        return distance
    }

    private func recoverUncoveredWheels(embedding: MLMultiArray, luminance: [UInt8], bounds: MaskBounds,
                                        bodyDistance: [Int], lanes: WheelLanes?,
                                        pixels: inout [Float]) throws {
        let shortSide = min(bounds.width, bounds.height)
        let radius = max(7, shortSide / 8)
        let rimDistance = shortSide / 3
        let core = distances(luminance.indices.map { luminance[$0] > 89 || pixels[$0] == 1 })
        var priorities = [Float](repeating: 0, count: pixels.count)
        let centerX = (bounds.left + bounds.right) / 2
        let centerY = (bounds.top + bounds.bottom) / 2
        var sectors = [[Int]](repeating: [], count: 4)
        for y in bounds.top..<bounds.bottom {
            for x in bounds.left..<bounds.right {
                let i = y * maskSize + x
                let distance = bodyDistance[i]
                guard core[i] >= max(3, shortSide / 42), distance <= rimDistance else { continue }
                let scale = Float(maskSize)
                let point = SIMD2((Float(x) + 0.5) / scale, (Float(y) + 0.5) / scale)
                let outsideLane = lanes?.contains(point) == false
                let effectiveCore = min(Float(core[i]), Float(shortSide) * 0.065)
                let score = effectiveCore - 0.10 * Float(distance) - 0.060 * Float(luminance[i])
                    + (lanes?.mirrorBonus(at: point) ?? 0) - (outsideLane ? 2.0 : 0)
                guard score > 1.5 else { continue }
                priorities[i] = score
                let sector = (x >= centerX ? 1 : 0) + (y >= centerY ? 2 : 0)
                sectors[sector].append(i)
            }
        }
        // Try separate parts of the car before retrying a region dominated by a shadow.
        let peakScores = sectors.map { $0.map { priorities[$0] }.max() ?? 0 }
        let sectorOrder = sectors.indices.sorted { peakScores[$0] > peakScores[$1] }
        var attempts = 0
        var retry = [Int]()
        for sector in sectorOrder {
            if try !probe(sector) { retry.append(sector) }
        }
        for sector in retry + sectorOrder where attempts < 5 {
            _ = try probe(sector)
        }

        func probe(_ sector: Int) throws -> Bool {
            guard let seed = sectors[sector].max(by: { priorities[$0] < priorities[$1] }),
                  priorities[seed] > 1.5 else { return true }
            attempts += 1
            let x = seed % maskSize, y = seed / maskSize
            let point = SIMD2((Float(x) + 0.5) / Float(maskSize), (Float(y) + 0.5) / Float(maskSize))
            let wheel = try decode(embedding: embedding, point: point)
            let region = wheelRegion(wheel.masks, scores: wheel.scores, x: x, y: y,
                                     bounds: bounds, existing: pixels, luminance: luminance)
            for index in region {
                pixels[index] = 1
                priorities[index] = 0
            }
            for row in max(bounds.top, y - radius)..<min(bounds.bottom, y + radius + 1) {
                for column in max(bounds.left, x - radius)..<min(bounds.right, x + radius + 1) {
                    priorities[row * maskSize + column] = 0
                }
            }
            return !region.isEmpty
        }
    }

    private func dominantBodyAxis(_ pixels: [Float], bounds: MaskBounds) -> SIMD2<Float>? {
        var n: Float = 0, sumX: Float = 0, sumY: Float = 0
        var sumXX: Float = 0, sumXY: Float = 0, sumYY: Float = 0
        for y in stride(from: bounds.top, to: bounds.bottom, by: 3) {
            for x in stride(from: bounds.left, to: bounds.right, by: 3) where pixels[y * maskSize + x] == 1 {
                let px = Float(x), py = Float(y)
                n += 1
                sumX += px
                sumY += py
                sumXX += px * px
                sumXY += px * py
                sumYY += py * py
            }
        }
        guard n > 1 else { return nil }
        let xx = sumXX - sumX * sumX / n
        let xy = sumXY - sumX * sumY / n
        let yy = sumYY - sumY * sumY / n
        guard hypot(xx - yy, 2 * xy) > 0.22 * (xx + yy) else { return nil }
        let angle = 0.5 * atan2(2 * xy, xx - yy)
        return SIMD2(cos(angle), sin(angle))
    }

    private struct WheelLanes {
        let center: SIMD2<Float>
        let axis: SIMD2<Float>
        let limit: Float
        let halfWidth: Float
        let mirroredHints: [SIMD2<Float>]

        init?(_ points: [SIMD2<Float>], bodyAxis: SIMD2<Float>?) {
            guard points.count == 4 else { return nil }
            let front = (points[0] + points[1]) / 2
            let rear = (points[2] + points[3]) / 2
            let offset = rear - front
            let length = hypot(offset.x, offset.y)
            guard length > 0.08 else { return nil }
            let midpoint = (front + rear) / 2
            center = midpoint
            let axleAxis = offset / length
            if let bodyAxis, abs(bodyAxis.x * axleAxis.x + bodyAxis.y * axleAxis.y) < 0.68 {
                axis = bodyAxis
                mirroredHints = points.map {
                    let delta = $0 - midpoint
                    return midpoint + 2 * (delta.x * bodyAxis.x + delta.y * bodyAxis.y) * bodyAxis - delta
                }
            } else {
                axis = axleAxis
                mirroredHints = []
            }
            let relative = points.map { $0 - midpoint }
            let direction = axis
            let lateral = relative.map { abs($0.x * direction.y - $0.y * direction.x) }.sorted()
            halfWidth = (lateral[1] + lateral[2]) / 2
            limit = relative.map { abs($0.x * direction.x + $0.y * direction.y) }.max() ?? 0
        }

        func mirrorBonus(at point: SIMD2<Float>) -> Float {
            mirroredHints.reduce(0) { best, hint in
                max(best, 3 * (1 - hypot(hint.x - point.x, hint.y - point.y) / 0.12))
            }
        }

        func contains(_ point: SIMD2<Float>) -> Bool {
            let delta = point - center
            let lateral = abs(delta.x * axis.y - delta.y * axis.x)
            let longitudinal = abs(delta.x * axis.x + delta.y * axis.y)
            return lateral >= halfWidth * 0.55 && longitudinal <= limit + halfWidth * 0.38
        }
    }

    private func wheelRegion(_ masks: MLMultiArray, scores: MLMultiArray, x: Int, y: Int,
                             bounds: MaskBounds, existing: [Float], luminance: [UInt8]? = nil) -> [Int] {
        let strides = masks.strides.map(\.intValue)
        let logits = masks.dataPointer.assumingMemoryBound(to: Float.self)
        let seed = y * maskSize + x
        let minimumArea = max(6, bounds.area / (luminance == nil ? 160 : 90))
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
            var dark = 0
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
                if let luminance, luminance[index] <= 105 { dark += 1 }
                if column > 0 { visit(index - 1) }
                if column + 1 < maskSize { visit(index + 1) }
                if row > 0 { visit(index - maskSize) }
                if row + 1 < maskSize { visit(index + maskSize) }
            }
            if luminance != nil {
                let width = maxX - minX + 1
                let height = maxY - minY + 1
                guard 5 * min(width, height) >= 2 * max(width, height) else { continue }
            }
            // Reject floor, reflections, and whole-car responses to an individual wheel prompt.
            guard region.count >= minimumArea, region.count <= maximumArea,
                  10 * inside >= 8 * region.count, 4 * novel >= region.count,
                  luminance == nil || 5 * dark >= 3 * region.count,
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
