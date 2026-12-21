import AVFoundation
import Foundation
import Vision

// The normalized host movie is upright and constant-rate. Sequential decoding
// avoids seeking back to the previous keyframe for every face measurement.
let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let frames = Int(CommandLine.arguments[2])!
let reader = try AVAssetReader(asset: asset)
guard let track = asset.tracks(withMediaType: .video).first else { exit(1) }
let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
])
output.alwaysCopiesSampleData = false
reader.add(output)
reader.startReading()
var samples = [[String: Double]]()
var frame = 0
while let buffer = output.copyNextSampleBuffer() {
    defer { frame += 1 }
    guard frame % 15 == 0 || frame == frames - 1 else { continue }
    autoreleasepool {
        guard let image = CMSampleBufferGetImageBuffer(buffer) else { return }
        let faceRequest = VNDetectFaceRectanglesRequest()
        let handler = VNImageRequestHandler(cvPixelBuffer: image, options: [:])
        guard (try? handler.perform([faceRequest])) != nil,
              let face = faceRequest.results?.max(by: {
                  $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height
              })?.boundingBox else { return }
        samples.append(["frame": Double(frame), "x": Double(face.midX), "y": 1 - Double(face.midY),
                        "width": Double(face.width), "height": Double(face.height)])
    }
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: samples))
