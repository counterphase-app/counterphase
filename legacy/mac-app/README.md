# Counterphase for Mac · deprecated standalone app

You can keep using the original app independently. [Download Mac v0.1.2](https://github.com/counterphase-app/counterphase/releases/tag/v0.1.2) or return to the [current browser beta](../../README.md). Installations are separate. Keep your existing data and backups.

This folder preserves the original Swift code, Xcode project, helper processes and build tools. The historical iOS prototype shares the Xcode project and is included to keep those references intact. It is not a release of the planned companion apps.

## Build locally

On a Mac with Xcode installed, run these from the repository root.

```sh
make -C legacy/mac-app counterphase
make -C legacy/mac-app test
```

Alternatively open [Topline.xcodeproj](Topline.xcodeproj) and select the Counterphase scheme. Topline was the working name. Avoid installing a development build over your working copy.

## Historical references

[Mac changelog](CHANGELOG.md) · [Build notes](CONTRIBUTING.md) · [Project background](PROJECT.md) · [Security reporting](../../SECURITY.md)

The version file, packaging scripts and appcast snapshot in this directory belong to the old app. The live update feed remains in [site/appcast.xml](../../site/appcast.xml). Use the [browser release tools](../../packaging/) for new releases.
