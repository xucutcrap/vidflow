// Vision runs locally. The parent supplies only verified, downscaled evidence
// JPEGs, in chronological order, with a fresh autorelease pool per frame.
import Foundation
import Vision

func recognize(_ file: String) -> Any {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.preferBackgroundProcessing = true
    if #available(macOS 12.0, *), let supported = try? request.supportedRecognitionLanguages() {
        request.recognitionLanguages = ["zh-Hans", "en-US", "zh-Hant"].filter { supported.contains($0) }
    }
    do {
        let handler = VNImageRequestHandler(url: URL(fileURLWithPath: file), options: [:])
        try handler.perform([request])
        return (request.results ?? []).compactMap { observation -> [String: Any]? in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let box = observation.boundingBox
            // Vision uses a bottom-left origin. All workbench boxes use top-left.
            return ["text": candidate.string, "confidence": candidate.confidence,
                    "rect": [box.minX, 1 - box.maxY, box.width, box.height]]
        }
    } catch {
        return NSNull()
    }
}

let results = CommandLine.arguments.dropFirst().map { path in
    autoreleasepool { recognize(path) }
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: results))
