import ShougLinkCore
import SwiftUI

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let panel = SharePanel(client: ClientConfiguration.load(role: .extensionReader), receive: { [weak self] in
            await SharedURL.receive(self?.extensionContext?.inputItems as? [NSExtensionItem] ?? [])
        }, copy: ClientConfiguration.copy, finish: { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: [])
        })
        let host = UIHostingController(rootView: panel.privacySensitive())
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
    }
}
