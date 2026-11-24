<img src="screenshots/icon.svg" alt="" width="64" height="64">

# BimCraft

One model. Every plan, section and schedule.

**[Website](https://getcadcraft.com/apps/bimcraft) | [Use it in your browser](https://getcadcraft.com/use/bimcraft) | [Download CadCraft Studio](https://getcadcraft.com/download#studio) | [Help and tutorials](https://getcadcraft.com/tutorials/bimcraft) | [News](https://getcadcraft.com/news) | [Suggest a feature](https://getcadcraft.com/suggest)**

[![BimCraft 0.11](screenshots/paper.png)](https://getcadcraft.com/use/bimcraft)

<sub>BimCraft 0.11 in the browser, dark theme. [A second view](screenshots/model.png).</sub>

BimCraft is the BIM authoring app in the [CadCraft](https://getcadcraft.com) family: Parametric walls, doors and windows on levels and grids, with views, schedules, sheets and clash checks from one model.

## Use it

Use it now at https://getcadcraft.com/use/bimcraft, or install CadCraft Studio, which carries all eight apps. Your files stay on your computer either way.

| Platform | Status |
|---|---|
| [Browser](web/) | 0.11: `bimcraft-browser-edition-v0.11.0.zip` in [Releases](https://github.com/getcadcraft/bimcraft/releases), or build it from a clone ([BUILDING.md](BUILDING.md#the-browser-edition)) |
| Desktop: [Windows](windows/), [Linux](linux/) | In [CadCraft Studio 0.11](https://github.com/getcadcraft/studio/releases/tag/studio-v0.11.0) (installer, `.deb`, AppImage); not code-signed yet |
| [macOS](macos/) | In [CadCraft Studio 0.11](https://github.com/getcadcraft/studio/releases/tag/studio-v0.11.0) (universal disk image, signed and notarized by Apple) |
| [Android](android/) | The Studio APK, on the [download page](https://getcadcraft.com/download#studio) |
| [iPad](ios/) | From the App Store when it is released; not in the store yet |

## Work on it

```sh
node devshell/serve.mjs     # Node 20.19 or newer, no packages; then open http://127.0.0.1:8000/
npm test                    # the app's tests; libraries are fetched by exact version
```

`app/` is the code in development (the same code on every platform; each release is a tag), `web/` `windows/` `linux/` `macos/` `ios/` `android/` hold what ships or builds it on each, `devshell/` runs it without the website (`devshell/README.md`), `tests/` and `fixtures/` are its tests and public sample files. How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md); building from source: [BUILDING.md](BUILDING.md).

## Repo map (for developers and AI agents)

This repository is one part of the CadCraft build chain:

- `bimcraft` (this repo): the app code and app-owned add-ons (`app/addons/`, including `visual-script`).
- `studio` repo: packs multiple app browser editions into one Studio suite (`pack/suite.mjs`).
- `desktop-shell` repo: turns one browser edition (or one Studio suite) into desktop installers/app bundles.
- `language-packs` repo: translation layers for apps, Studio and add-ons.
- `addons` repo: add-on authoring docs/templates/examples for external add-ons.

Typical flow:

1. Build BimCraft browser edition here (`node devshell/edition.mjs`).
2. Optionally compose a Studio suite in the `studio` repo.
3. Package desktop app/installer in `desktop-shell` with `--edition`.

## License

Apache License 2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). Libraries and their licenses: [THIRD_PARTY.md](THIRD_PARTY.md). Where the code comes from: [PROVENANCE.md](PROVENANCE.md). The names are trademarks; a fork must rename: [TRADEMARKS.md](TRADEMARKS.md).
