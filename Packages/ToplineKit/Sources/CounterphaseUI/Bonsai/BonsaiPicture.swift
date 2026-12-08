// One tree as a view: a Canvas that fills a scene's shapes, all of them or one part. No state and no timers. It is
// Equatable so that SwiftUI leaves the drawing alone while the scene is the same: a breeze changes only the transform
// laid on the tree's part (BonsaiCompanion), never the picture.

import SwiftUI

struct BonsaiPicture: View, Equatable {
    var scene: BonsaiScene
    var part: BonsaiPart?

    var body: some View {
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            BonsaiArt.draw(scene, part: part, in: &context, size: size)
        }
        .accessibilityHidden(true)
    }
}
