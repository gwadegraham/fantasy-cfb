import UIKit

// The picture on a game alert: each team's color, logo and score, with one line
// under them. The data comes from modules/alert-card.js on the server.
struct ScoreCard: Decodable {

    struct Team: Decodable {
        let name: String
        let abbr: String
        let color: String?
        let logo: String?
        let points: Int?
    }

    let home: Team
    let away: Team
    let status: String
    let note: String
    let tone: String
    let captain: Bool
    let mine: String

    static let size = CGSize(width: 398, height: 224)
    private static let barHeight: CGFloat = 44
    private static let logoSize: CGFloat = 76
    private static let outline: CGFloat = 2
    private static let divider: CGFloat = 2
    private static let gap: CGFloat = 14

    private static let navy = UIColor(hex: "#101322")!
    private static let text = UIColor(hex: "#F4F6FB")!
    private static let muted = UIColor(hex: "#A4A9C2")!
    private static let gold = UIColor(hex: "#E0B341")!

    // MARK: Layout

    // Away on the left, as the text reads.
    private func frame(isHome: Bool) -> CGRect {
        let width = (Self.size.width - Self.divider) / 2
        return CGRect(x: isHome ? width + Self.divider : 0, y: 0, width: width, height: Self.size.height - Self.barHeight)
    }

    private func scoreText(_ team: Team, color: UIColor) -> NSAttributedString? {
        team.points.map { NSAttributedString(string: String($0), attributes: [
            .font: UIFont.systemFont(ofSize: 56, weight: .bold), .foregroundColor: color
        ]) }
    }

    private func logoBox(_ team: Team, in half: CGRect) -> CGRect {
        let score = scoreText(team, color: .white).map { $0.size().width + Self.gap } ?? 0
        return CGRect(x: half.midX - (Self.logoSize + score) / 2, y: half.midY - Self.logoSize / 2 - 12,
                      width: Self.logoSize, height: Self.logoSize)
    }

    // MARK: Drawing

    func image(home homeLogo: UIImage?, away awayLogo: UIImage?) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = true
        return UIGraphicsImageRenderer(size: Self.size, format: format).image { context in
            Self.navy.setFill()
            context.fill(CGRect(origin: .zero, size: Self.size))
            draw(away, logo: awayLogo, isHome: false, trailing: (away.points ?? 0) < (home.points ?? 0), context)
            draw(home, logo: homeLogo, isHome: true, trailing: (home.points ?? 0) < (away.points ?? 0), context)
            drawBar()
        }
    }

    private func draw(_ team: Team, logo: UIImage?, isHome: Bool, trailing: Bool, _ context: UIGraphicsImageRendererContext) {
        let half = frame(isHome: isHome)
        let background = team.color.flatMap(UIColor.init(hex:)) ?? UIColor(hex: "#2A2E42")!
        background.setFill()
        context.fill(half)
        // Gold and light blue teams need dark text.
        let ink = background.isLight ? Self.navy : UIColor.white

        let box = logoBox(team, in: half)
        if let logo = logo, logo.size.width > 0, logo.size.height > 0 {
            Self.drawOutlined(logo, in: box)
        } else {
            Self.centered(team.abbr, size: 26, weight: .bold, color: ink, in: box, midY: box.midY)
        }

        if let score = scoreText(team, color: ink.withAlphaComponent(trailing ? 0.8 : 1)) {
            score.draw(at: CGPoint(x: box.maxX + Self.gap, y: box.midY - score.size().height / 2))
        }
        Self.centered(team.name, size: 14, weight: .semibold, color: ink, in: half.insetBy(dx: 10, dy: 0), midY: box.maxY + 18)
    }

    // Many logos are their team's own color (Texas is burnt orange on burnt
    // orange), so each gets a thin white edge that follows its shape.
    private static func drawOutlined(_ logo: UIImage, in box: CGRect) {
        let room = box.insetBy(dx: outline, dy: outline)
        let scale = min(room.width / logo.size.width, room.height / logo.size.height)
        let size = CGSize(width: logo.size.width * scale, height: logo.size.height * scale)
        let place = CGRect(x: box.midX - size.width / 2, y: box.midY - size.height / 2, width: size.width, height: size.height)
        let white = logo.withTintColor(.white, renderingMode: .alwaysOriginal)
        for step in 0..<24 {
            let angle = CGFloat(step) * .pi / 12
            white.draw(in: place.offsetBy(dx: cos(angle) * outline, dy: sin(angle) * outline))
        }
        logo.draw(in: place)
    }

    private func drawBar() {
        let font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        let line = NSMutableAttributedString()
        func add(_ string: String, _ color: UIColor) {
            line.append(NSAttributedString(string: string, attributes: [.font: font, .foregroundColor: color]))
        }
        add(status, Self.text)
        if !note.isEmpty {
            if !status.isEmpty { add("  |  ", Self.muted) }
            add(note, noteColor)
        }
        if captain {
            let crown = NSTextAttachment()
            crown.image = UIImage(systemName: "crown.fill")?.withTintColor(Self.gold, renderingMode: .alwaysOriginal)
            crown.bounds = CGRect(x: 0, y: -2, width: 20, height: 16)
            add("  ", Self.text)
            line.append(NSAttributedString(attachment: crown))
            add(" Captain", Self.text)
        }
        let size = line.size()
        line.draw(at: CGPoint(x: (Self.size.width - size.width) / 2, y: Self.size.height - (Self.barHeight + size.height) / 2))
    }

    private var noteColor: UIColor {
        switch tone {
        case "good": return UIColor(hex: "#22C37A")!
        case "bad": return UIColor(hex: "#ed5858")!
        case "gold": return Self.gold
        default: return Self.text
        }
    }

    // One centered line, shrunk to fit a long name.
    private static func centered(_ string: String, size: CGFloat, weight: UIFont.Weight, color: UIColor, in box: CGRect, midY: CGFloat) {
        func make(_ points: CGFloat) -> NSAttributedString {
            NSAttributedString(string: string, attributes: [.font: UIFont.systemFont(ofSize: points, weight: weight), .foregroundColor: color])
        }
        var line = make(size)
        if line.size().width > box.width { line = make(size * box.width / line.size().width) }
        line.draw(at: CGPoint(x: box.midX - line.size().width / 2, y: midY - line.size().height / 2))
    }
}

extension UIColor {
    // "#ba0c2f"
    convenience init?(hex: String) {
        guard hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: CGFloat(value >> 16 & 0xff) / 255, green: CGFloat(value >> 8 & 0xff) / 255,
                  blue: CGFloat(value & 0xff) / 255, alpha: 1)
    }

    // White text on it would fall under 3:1 (WCAG relative luminance).
    var isLight: Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0
        getRed(&r, green: &g, blue: &b, alpha: nil)
        func linear(_ c: CGFloat) -> CGFloat { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 1.05 / (0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) + 0.05) < 3
    }
}
