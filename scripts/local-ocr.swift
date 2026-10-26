import Foundation
import Vision
import ImageIO

// Local only. No image or text leaves this process.
do {
    guard CommandLine.arguments.count == 2 else { throw NSError(domain: "OCR", code: 1, userInfo: [NSLocalizedDescriptionKey: "Expected one image path"]) }
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    let supported = try request.supportedRecognitionLanguages()
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US", "ru-RU"].filter { supported.contains($0) }
    let handler = VNImageRequestHandler(url: url, options: [:])
    try handler.perform([request])
    let observations = (request.results ?? []).compactMap { observation -> (VNRecognizedTextObservation, VNRecognizedText)? in
        guard let best = observation.topCandidates(1).first else { return nil }
        return (observation, best)
    }
    let regions: [[String: Any]] = observations.map { observation, candidate in
        let rect = observation.boundingBox  // Apple Vision origin: bottom-left
        return ["text": candidate.string, "x": Double(rect.minX), "y": Double(1 - rect.maxY),
                "width": Double(rect.width), "height": Double(rect.height), "confidence": Double(candidate.confidence)]
    }
    let output: [String: Any] = ["text": observations.map { $0.1.string }.joined(separator: "\n"),
                                 "regions": regions, "languages": request.recognitionLanguages, "engine": "apple_vision"]
    let bytes = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
    FileHandle.standardOutput.write(bytes)
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
