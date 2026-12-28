import AppKit

// 访达负责绘制和本地化两个图标。这里只画操作说明和引导线，坐标与 dmg.py 一致。
let size = NSSize(width: 640, height: 348)
let ink = NSColor(srgbRed: 0.13, green: 0.13, blue: 0.19, alpha: 1)
let muted = NSColor(srgbRed: 0.36, green: 0.37, blue: 0.46, alpha: 1)
let accent = NSColor(srgbRed: 0.39, green: 0.27, blue: 0.87, alpha: 1)

func label(_ text: String, _ top: CGFloat, _ points: CGFloat, _ weight: NSFont.Weight, _ color: NSColor) {
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: points, weight: weight),
        .foregroundColor: color, .paragraphStyle: style
    ]
    (text as NSString).draw(in: NSRect(x: 12, y: size.height - top - 36, width: 616, height: 36),
                            withAttributes: attrs)
}

let footer = CommandLine.arguments.last == "developer-id"
    ? "Corvix   ·   Apple 芯片   ·   Developer ID"
    : "本机内测版   ·   Apple 芯片   ·   未经 Apple 公证"

for scale in [1, 2] {
    let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width) * scale,
        pixelsHigh: Int(size.height) * scale, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    image.size = size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
    let pale = NSColor(srgbRed: 0.95, green: 0.94, blue: 1, alpha: 1)
    NSGradient(starting: .white, ending: pale)!.draw(in: NSRect(origin: .zero, size: size), angle: 90)
    label("安装 Corvix", 31, 25, .semibold, ink)
    label("将左侧的 Corvix 拖到右侧的「应用程序」", 74, 14, .regular, muted)
    let arrow = NSBezierPath()
    arrow.lineWidth = 3
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    arrow.move(to: NSPoint(x: 272, y: 167))
    arrow.line(to: NSPoint(x: 368, y: 167))
    arrow.move(to: NSPoint(x: 355, y: 180))
    arrow.line(to: NSPoint(x: 368, y: 167))
    arrow.line(to: NSPoint(x: 355, y: 154))
    accent.setStroke()
    arrow.stroke()
    label("复制完成后推出磁盘映像，从「应用程序」打开 Corvix", 285, 13, .medium, ink)
    label(footer, 310, 11, .regular, muted)
    NSGraphicsContext.restoreGraphicsState()
    let filename = scale == 1 ? "install.png" : "install@2x.png"
    try image.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: filename))
}
