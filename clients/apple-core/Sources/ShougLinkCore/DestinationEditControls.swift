import SwiftUI

/// Optional controls shown only for the parts the user can actually remove.
public struct DestinationEditControls: View {
    private let form: CreationForm
    private let original: String?

    public init(form: CreationForm, original: String? = nil) {
        self.form = form
        self.original = original
    }

    public var body: some View {
        let edits = form.destinationEdits
        if edits.count == 1, let edit = edits.first {
            editButton(edit)
        } else if !edits.isEmpty {
            Menu {
                ForEach(edits, id: \.self) { edit in editButton(edit) }
            } label: {
                Label("転送先URLを整える", systemImage: "link")
            }
            .accessibilityIdentifier("chooseDestinationEdit")
        }
        if let original, form.canRestoreSharedDestination(original) {
            Button("元の URL に戻す") { form.destination = original }
                .accessibilityIdentifier("restoreURL")
        }
        if form.canUndoDestinationEdit {
            Button {
                form.undoDestinationEdit()
            } label: {
                Label("URLの変更を取り消す", systemImage: "arrow.uturn.backward")
            }
            .accessibilityIdentifier("undoDestinationEdit")
        }
    }

    private func editButton(_ edit: DestinationEdit) -> some View {
        Button(edit.label) { form.editDestination(edit) }
            .accessibilityIdentifier(identifier(for: edit))
    }

    private func identifier(for edit: DestinationEdit) -> String {
        switch edit {
        case .removeQuery: "omitQuery"
        case .removeFragment: "omitFragment"
        case .removeBoth: "omitQueryAndFragment"
        }
    }
}
