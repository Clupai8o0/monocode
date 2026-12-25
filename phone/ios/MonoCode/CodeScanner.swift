import AVFoundation
import SwiftUI
import VisionKit

/// The camera, looking for one QR code. It reports the first one it reads and then stops.
struct CodeScanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    static var isSupported: Bool { DataScannerViewController.isSupported }

    /// Asks for the camera the first time.
    static func allowed() async -> Bool
    {
        await AVCaptureDevice.requestAccess(for: .video)
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private var found: ((String) -> Void)?

        init(_ found: @escaping (String) -> Void)
        {
            self.found = found
        }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem])
        {
            for case .barcode(let code) in items {
                if let text = code.payloadStringValue, let report = found {
                    found = nil
                    scanner.stopScanning()
                    report(text)
                    return
                }
            }
        }
    }

    func makeCoordinator() -> Coordinator
    {
        Coordinator(found)
    }

    func makeUIViewController(context: Context) -> DataScannerViewController
    {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context)
    {
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator)
    {
        scanner.stopScanning()
    }
}
