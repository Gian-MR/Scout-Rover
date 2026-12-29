import CoreImage
import CoreML
import Foundation

enum VisionError: Error {
    case invalidImage
    case unsupportedModel
    case missingOutput
    case pixelBuffer(CVReturn)
}

struct VisionModel {
    let model: MLModel
    let input: CVPixelBuffer
    let task: String
    let context = CIContext()
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    init(url: URL, task: String) throws {
        self.task = task
        let configuration = MLModelConfiguration()
        configuration.computeUnits = .all
        model = try MLModel(contentsOf: url, configuration: configuration)
        guard let size = model.modelDescription.inputDescriptionsByName["image"]?.imageConstraint else {
            throw VisionError.unsupportedModel
        }
        var buffer: CVPixelBuffer?
        let attributes = [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary
        let result = CVPixelBufferCreate(
            nil, size.pixelsWide, size.pixelsHigh, kCVPixelFormatType_32BGRA, attributes, &buffer
        )
        guard result == kCVReturnSuccess, let buffer else { throw VisionError.pixelBuffer(result) }
        input = buffer
    }

    func predict(imageData: Data, rgba: Bool) throws -> (width: Int, height: Int, pixels: Data) {
        let width = CVPixelBufferGetWidth(input)
        let height = CVPixelBufferGetHeight(input)
        let image: CIImage
        if rgba {
            guard task == "yolo", imageData.count == width * height * 4,
                  let sRGB = CGColorSpace(name: CGColorSpace.sRGB) else { throw VisionError.invalidImage }
            image = CIImage(bitmapData: imageData, bytesPerRow: width * 4,
                            size: CGSize(width: width, height: height), format: .RGBA8, colorSpace: sRGB)
        } else {
            guard let decoded = CIImage(data: imageData), !decoded.extent.isEmpty else { throw VisionError.invalidImage }
            image = decoded
        }
        let resized = image.transformed(by: CGAffineTransform(
            scaleX: CGFloat(width) / image.extent.width,
            y: CGFloat(height) / image.extent.height
        ))
        context.render(resized, to: input, bounds: resized.extent, colorSpace: colorSpace)
        let features = try MLDictionaryFeatureProvider(dictionary: ["image": MLFeatureValue(pixelBuffer: input)])
        let prediction = try model.prediction(from: features)
        if task == "yolo" {
            return try detections(from: prediction)
        }
        return try depthMap(from: prediction)
    }

    private func detections(from prediction: any MLFeatureProvider) throws -> (Int, Int, Data) {
        guard let outputName = model.modelDescription.outputDescriptionsByName.keys.first,
              let output = prediction.featureValue(for: outputName)?.multiArrayValue,
              output.shape.map(\.intValue) == [1, 300, 6] else {
            throw VisionError.missingOutput
        }
        var values = [Float]()
        values.reserveCapacity(output.count)
        for row in 0..<300 {
            for column in 0..<6 {
                values.append(output[[0, NSNumber(value: row), NSNumber(value: column)]].floatValue)
            }
        }
        return (6, 300, values.withUnsafeBytes { Data($0) })
    }

    private func depthMap(from prediction: any MLFeatureProvider) throws -> (Int, Int, Data) {
        guard let depth = prediction.featureValue(for: "depth")?.imageBufferValue else {
            throw VisionError.missingOutput
        }
        let outputWidth = CVPixelBufferGetWidth(depth)
        let outputHeight = CVPixelBufferGetHeight(depth)
        guard CVPixelBufferGetPixelFormatType(depth) == kCVPixelFormatType_OneComponent16Half else {
            throw VisionError.unsupportedModel
        }
        let lock = CVPixelBufferLockBaseAddress(depth, .readOnly)
        guard lock == kCVReturnSuccess else { throw VisionError.pixelBuffer(lock) }
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(depth) else { throw VisionError.missingOutput }
        let stride = CVPixelBufferGetBytesPerRow(depth)
        var values = [Float](repeating: 0, count: outputWidth * outputHeight)
        for row in 0..<outputHeight {
            let inputRow = base.advanced(by: row * stride).assumingMemoryBound(to: Float16.self)
            for column in 0..<outputWidth {
                values[row * outputWidth + column] = Float(inputRow[column])
            }
        }
        let pixels = values.withUnsafeBytes { Data($0) }
        return (outputWidth, outputHeight, pixels)
    }
}

@main
struct VisionRunner {
    static func main() throws {
        let arguments = CommandLine.arguments
        let task = arguments[1]
        let modelURL = URL(fileURLWithPath: arguments[2])
        let predictMask: ((Data, [Float]) throws -> (width: Int, height: Int, pixels: Data))?
        switch task {
        case "mask":
            let sam = try MobileSAM(
                encoderURL: modelURL,
                decoderURL: URL(fileURLWithPath: arguments[3]),
                weightsURL: URL(fileURLWithPath: arguments[4])
            )
            predictMask = { image, prompt in
                let wheels = stride(from: 4, to: prompt.count, by: 2).map {
                    SIMD2(prompt[$0], prompt[$0 + 1])
                }
                return try sam.predict(imageData: image, box: Array(prompt.prefix(4)), wheels: wheels)
            }
        case "mask-edgesam":
            let sam = try EdgeSAM(encoderURL: modelURL, decoderURL: URL(fileURLWithPath: arguments[3]))
            predictMask = sam.predict
        default:
            predictMask = nil
        }
        let model = predictMask == nil ? try VisionModel(url: modelURL, task: task) : nil
        let stdout = FileHandle.standardOutput
        while let line = readLine() {
            do {
                let parts = line.split(separator: " ", maxSplits: 1)
                let rgba = task == "yolo" && line == "rgba"
                let image: Data
                if rgba {
                    // Use the same buffered stdin as readLine. The fixed-size
                    // payload can contain arbitrary bytes, including newlines.
                    var bytes = Data(count: 640 * 640 * 4)
                    let count = bytes.withUnsafeMutableBytes { buffer in
                        fread(buffer.baseAddress, 1, buffer.count, stdin)
                    }
                    guard count == bytes.count else { return }
                    image = bytes
                } else if let encoded = parts.last, let decoded = Data(base64Encoded: String(encoded)) {
                    image = decoded
                } else {
                    throw VisionError.invalidImage
                }
                let result = try autoreleasepool {
                    if let predictMask {
                        let prompt = parts[0].split(separator: ",").compactMap { Float($0) }
                        guard parts.count == 2, prompt.count == 4 || prompt.count == 12,
                              prompt.allSatisfy({ (0...1).contains($0) }),
                              prompt[0] < prompt[2], prompt[1] < prompt[3] else { throw VisionError.invalidImage }
                        return try predictMask(image, prompt)
                    }
                    guard let model else { throw VisionError.unsupportedModel }
                    return try model.predict(imageData: image, rgba: rgba)
                }
                try stdout.write(contentsOf: Data("\(result.width) \(result.height) \(result.pixels.base64EncodedString())\n".utf8))
            } catch {
                try stdout.write(contentsOf: Data("error\n".utf8))
                FileHandle.standardError.write(Data("\(error)\n".utf8))
            }
        }
    }
}
