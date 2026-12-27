import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation

public enum QRCode {
    public static func png(for link: ShortLink) throws -> Data {
        let generator = CIFilter.qrCodeGenerator()
        generator.message = Data(link.shortURL.absoluteString.utf8)
        generator.correctionLevel = "M"
        guard let output = generator.outputImage else { throw LinkError.qr }
        let background = CIImage(color: .white).cropped(to: output.extent.insetBy(dx: -4, dy: -4))
        let image = output.composited(over: background).transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        let context = CIContext(options: [.useSoftwareRenderer: true])
        guard let data = context.pngRepresentation(of: image, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
            else { throw LinkError.qr }
        return data
    }
}
