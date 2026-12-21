import AVFoundation
import Foundation
import Vision

// Read the already normalized, upright, constant-rate recording in presentation
// order. stdout is a binary PGM stream for ffmpeg. Never log diagnostics there.
enum AnalysisError: Error { case noVideo, badFrame, missingMask, unsupported }

@available(macOS 12.0, *)
func handsInFrame(_ observations: [VNHumanHandPoseObservation]) -> [[[Double]]] {
    let joints: [VNHumanHandPoseObservation.JointName] = [
        .wrist, .thumbTip, .indexMCP, .indexPIP, .indexTip, .middleMCP, .middlePIP,
        .middleTip, .ringPIP, .ringTip, .littlePIP, .littleTip
    ]
    return observations.map { observation in
        joints.map { joint -> [Double] in
            guard let p = try? observation.recognizedPoint(joint), p.confidence >= 0.35 else { return [] }
            return [Double(p.location.x), 1 - Double(p.location.y)]
        }
    }
}

func writeMask(_ buffer: CVPixelBuffer) throws -> Bool {
    guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { throw AnalysisError.missingMask }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { throw AnalysisError.missingMask }
    let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer)
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    var data = Data("P5\n\(w) \(h)\n255\n".utf8)
    data.reserveCapacity(w * h + 32)
    var occupied = 0
    for row in 0..<h {
        let bytes = base.advanced(by: row * stride).assumingMemoryBound(to: UInt8.self)
        data.append(bytes, count: w)
        if row % 8 == 0 {
            for x in Swift.stride(from: 0, to: w, by: 8) where bytes[x] > 128 { occupied += 1 }
        }
    }
    FileHandle.standardOutput.write(data)
    return occupied > max(1, w * h / 6400)
}

@available(macOS 12.0, *)
func analyze(_ source: URL, _ folder: URL) throws {
    let asset = AVURLAsset(url: source)
    guard let track = asset.tracks(withMediaType: .video).first else { throw AnalysisError.noVideo }
    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw AnalysisError.noVideo }
    reader.add(output)
    guard reader.startReading() else { throw AnalysisError.noVideo }
    let segmentation = VNGeneratePersonSegmentationRequest()
    segmentation.qualityLevel = .balanced
    segmentation.outputPixelFormat = kCVPixelFormatType_OneComponent8
    let hands = VNDetectHumanHandPoseRequest()
    hands.maximumHandCount = 2
    let sequence = VNSequenceRequestHandler()
    var frame = 0, visible = 0, samples = [[String: Any]]()
    let progress = folder.appendingPathComponent("progress")
    while let sample = output.copyNextSampleBuffer() {
        try autoreleasepool {
            guard let image = CMSampleBufferGetImageBuffer(sample) else { throw AnalysisError.badFrame }
            // Keep segmentation state across frames, even when a hand is lost.
            try sequence.perform([segmentation], on: image)
            guard let mask = segmentation.results?.first?.pixelBuffer else { throw AnalysisError.missingMask }
            if try writeMask(mask) { visible += 1 }
            if frame % 2 == 0 {
                let handler = VNImageRequestHandler(cvPixelBuffer: image, options: [:])
                try handler.perform([hands])
                let poses = handsInFrame(hands.results ?? [])
                if !poses.isEmpty { samples.append(["frame": frame, "hands": poses]) }
            }
            frame += 1
            if frame % 15 == 0 { try Data(String(frame).utf8).write(to: progress, options: .atomic) }
        }
    }
    guard reader.status == .completed else { throw AnalysisError.badFrame }
    let report: [String: Any] = ["frames": frame, "visible": visible, "samples": samples]
    try JSONSerialization.data(withJSONObject: report).write(to: folder.appendingPathComponent("poses.json"))
}

if #available(macOS 12.0, *) {
    try analyze(URL(fileURLWithPath: CommandLine.arguments[1]), URL(fileURLWithPath: CommandLine.arguments[2]))
} else {
    throw AnalysisError.unsupported
}
