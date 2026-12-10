// Direct attachment preview pills on Brief mail cards and favourite mail rows. Clicking a pill opens macOS Quick Look
// from the locally stored message (nothing is fetched or opened until clicked); incomplete or oversized attachments
// open the mail in the Mail reader instead.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
#if os(macOS)
import AppKit
import QuickLook
#endif

/// Pure selection/resolution logic for inline Brief attachment pills (tested without Quick Look UI).
enum BriefAttachmentLogic {
    /// Maximum pills rendered inline on a Brief card or favourite row before folding the rest into "+N more".
    static let inlineLimit = 3

    struct Display: Equatable {
        var visible: [MailAttachment]
        var overflow: Int
    }

    static func display(_ attachments: [MailAttachment], limit: Int = inlineLimit) -> Display {
        guard attachments.count > limit else { return Display(visible: attachments, overflow: 0) }
        return Display(visible: Array(attachments.prefix(limit)), overflow: attachments.count - limit)
    }

    enum ActionResult: Equatable {
        case preview(URL)
        case openInMail
    }

    /// Resolves a click on one attachment pill: writes a temporary copy for Quick Look when local bytes exist,
    /// otherwise falls back to opening the email in Mail.
    static func resolveClick(
        msgID: Int64,
        attachment: MailAttachment,
        loadData: (Int64, MailAttachment) -> Data?,
        writeTemp: (Data, String, Int64, Int) -> URL? = AttachmentFiles.temporary
    ) -> ActionResult {
        guard attachment.complete,
              let data = loadData(msgID, attachment),
              !data.isEmpty,
              let url = writeTemp(data, attachment.name, msgID, attachment.index) else {
            return .openInMail
        }
        return .preview(url)
    }
}

/// Compact inline attachment pills for a mail item on the Brief, with direct macOS Quick Look preview on click.
struct BriefAttachmentPills: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var msgID: Int64
    var files: [String]
    var compact: Bool = false
    @State private var preview: URL?
    @State private var note: String?

    var body: some View {
        if !files.isEmpty {
            let attachments = model.mailAttachments(msgID, files)
            if !attachments.isEmpty {
                let layout = BriefAttachmentLogic.display(attachments)
                VStack(alignment: .leading, spacing: 4) {
                    FlowRow(spacing: 6) {
                        ForEach(layout.visible) { attachment in
                            BriefAttachmentPill(
                                attachment: attachment,
                                compact: compact,
                                onPreview: { handlePreview(attachment) },
                                onOpen: { handleOpen(attachment) },
                                onSave: { handleSave(attachment) }
                            )
                        }
                        if layout.overflow > 0 {
                            Button { model.navigate(.mailID(msgID)) } label: {
                                Text("+\(layout.overflow) more")
                                    .font(.system(size: compact ? 11.5 : 12, weight: .medium))
                                    .foregroundStyle(p.dim)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, compact ? 3 : 4)
                                    .background(Capsule().fill(p.card2))
                                    .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .apHelp("Open this mail to see all \(attachments.count) attachments")
                        }
                    }
                    if let note {
                        Text(note)
                            .font(.system(size: 11.5))
                            .foregroundStyle(p.faint)
                            .lineLimit(1)
                    }
                }
                #if os(macOS)
                .quickLookPreview($preview)
                #endif
            }
        }
    }

    private func handlePreview(_ a: MailAttachment) {
        note = nil
        switch BriefAttachmentLogic.resolveClick(msgID: msgID, attachment: a, loadData: model.mailAttachmentData) {
        case .preview(let url):
            preview = url
        case .openInMail:
            model.navigate(.mailID(msgID))
        }
    }

    private func handleOpen(_ a: MailAttachment) {
        #if os(macOS)
        note = nil
        switch BriefAttachmentLogic.resolveClick(msgID: msgID, attachment: a, loadData: model.mailAttachmentData) {
        case .preview(let url):
            if !NSWorkspace.shared.open(url) { note = "Could not open \(a.name)" }
        case .openInMail:
            model.navigate(.mailID(msgID))
        }
        #endif
    }

    private func handleSave(_ a: MailAttachment) {
        #if os(macOS)
        guard a.complete, let data = model.mailAttachmentData(msgID, a) else {
            model.navigate(.mailID(msgID))
            return
        }
        let panel = NSSavePanel()
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.nameFieldStringValue = AttachmentFormat.safeFileName(a.name)
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try data.write(to: url, options: .atomic)
            note = "Saved \(url.lastPathComponent)"
        } catch {
            note = "Could not save \(a.name)"
        }
        #endif
    }
}

private struct BriefAttachmentPill: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var attachment: MailAttachment
    var compact: Bool
    var onPreview: () -> Void
    var onOpen: () -> Void
    var onSave: () -> Void

    var body: some View {
        Button(action: onPreview) {
            HStack(spacing: 5) {
                Image(systemName: AttachmentFormat.symbol(name: attachment.name, type: attachment.type))
                    .font(.system(size: compact ? 11 : 11.5, weight: .medium))
                    .foregroundStyle(hover ? p.voice : p.dim)
                Text(attachment.name)
                    .font(.system(size: compact ? 11.5 : 12, weight: .medium))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: compact ? 180 : 220, alignment: .leading)
                if attachment.complete, attachment.size > 0 {
                    Text(AttachmentFormat.size(attachment.size))
                        .font(.system(size: compact ? 10.5 : 11))
                        .foregroundStyle(p.faint)
                        .fixedSize()
                }
                if hover, attachment.complete {
                    Image(systemName: "eye")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(p.voice)
                }
            }
            .padding(.horizontal, compact ? 8 : 9)
            .padding(.vertical, compact ? 3.5 : 4.5)
            .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(hover ? p.voice.opacity(0.08) : p.card2)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .strokeBorder(hover ? p.voice.opacity(0.35) : p.line, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(attachment.complete ? "Preview \(attachment.name) with Quick Look" : "Open this mail to view \(attachment.name)")
        .accessibilityLabel(Text(attachment.complete && attachment.size > 0
            ? "Preview attachment \(attachment.name), \(AttachmentFormat.size(attachment.size))"
            : "Open mail for attachment \(attachment.name)"))
        .contextMenu {
            if attachment.complete {
                Button("Quick Look", action: onPreview)
                Button("Open", action: onOpen)
                Button("Save…", action: onSave)
            } else {
                Button("Open in Mail", action: onPreview)
            }
        }
    }
}
