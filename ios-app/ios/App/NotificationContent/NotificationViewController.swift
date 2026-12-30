import UIKit
import UserNotifications
import UserNotificationsUI

// What a long press on a game alert shows: the score card NotificationService
// attached. It is here because iOS takes the small Lock Screen picture and the
// big one from the same attachment, and ours are different: the logo, then this.
final class NotificationViewController: UIViewController, UNNotificationContentExtension {

    private let imageView = UIImageView()

    override func viewDidLoad() {
        super.viewDidLoad()
        imageView.frame = view.bounds
        imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        imageView.contentMode = .scaleAspectFit
        view.addSubview(imageView)
    }

    func didReceive(_ notification: UNNotification) {
        guard let card = notification.request.content.attachments.first(where: { $0.identifier == "score-card" }),
              card.url.startAccessingSecurityScopedResource() else { return }
        defer { card.url.stopAccessingSecurityScopedResource() }
        guard let image = (try? Data(contentsOf: card.url)).flatMap(UIImage.init(data:)) else { return }
        imageView.image = image
        imageView.isAccessibilityElement = false
        preferredContentSize = CGSize(width: view.bounds.width, height: view.bounds.width * image.size.height / image.size.width)
    }
}
