import UIKit
import UserNotifications

// Runs before an alert with `mutable-content` shows, for up to 30 seconds, and
// attaches the team's logo and the score card. Whatever goes wrong, the alert still shows as text.
final class NotificationService: UNNotificationServiceExtension {

    private var deliver: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let content = request.content.mutableCopy() as? UNMutableNotificationContent
        self.deliver = contentHandler
        self.content = content

        guard let content = content,
              let data = request.content.userInfo["card"].flatMap({ try? JSONSerialization.data(withJSONObject: $0) }),
              let card = try? JSONDecoder().decode(ScoreCard.self, from: data) else {
            return finish()
        }

        loadLogos(for: card) { home, away in
            guard let picture = Self.attachment("score-card", card.image(home: home, away: away)) else { return self.finish() }
            // iOS shows the first attachment as the small Lock Screen picture.
            // The category opens the NotificationContent extension on a long press.
            let logo = (card.mine == "home" ? home : away).flatMap { Self.attachment("logo", $0) }
            content.attachments = [logo, picture].compactMap { $0 }
            content.categoryIdentifier = "score-card"
            self.finish()
        }
    }

    // Out of time: show the alert as it is.
    override func serviceExtensionTimeWillExpire() {
        finish()
    }

    // Both paths above can get here; only the first may answer.
    private func finish() {
        DispatchQueue.main.async {
            guard let deliver = self.deliver, let content = self.content else { return }
            self.deliver = nil
            deliver(content)
        }
    }

    private func loadLogos(for card: ScoreCard, then done: @escaping (UIImage?, UIImage?) -> Void) {
        let group = DispatchGroup()
        var home: UIImage?
        var away: UIImage?
        func load(_ team: ScoreCard.Team, _ set: @escaping (UIImage?) -> Void) {
            guard let url = team.logo.flatMap(URL.init(string:)), url.scheme == "https" else { return }
            group.enter()
            let request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 10)
            URLSession.shared.dataTask(with: request) { data, _, _ in
                let image = data.flatMap(UIImage.init(data:))
                DispatchQueue.main.async {
                    set(image)
                    group.leave()
                }
            }.resume()
        }
        load(card.home) { home = $0 }
        load(card.away) { away = $0 }
        group.notify(queue: .main) { done(home, away) }
    }

    private static func attachment(_ name: String, _ image: UIImage) -> UNNotificationAttachment? {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).png")
        guard let png = image.pngData(), (try? png.write(to: file)) != nil else { return nil }
        return try? UNNotificationAttachment(identifier: name, url: file)
    }
}
