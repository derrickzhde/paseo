# Markdown rendering

All Markdown surfaces use one engine, `MarkdownRenderer`. Callers supply Markdown and, when needed, its file location. Source adaptation and renderer configuration stay in `components/markdown`.

## Invariants

- A completed message is one text view, so selection crosses blocks. Keep it in one row.
- Blocks are separated by one gap, `density.blockGap`. Change the gap. Do not give a block type its own margins.
- Both engines reparse the whole `markdown` prop on each update. A streaming reply must seal closed blocks and grow only a tail, or it gets quadratic.
- On web, a row must have content in its first commit, or list measurement breaks. Preload the WASM parser or gate on `useMarkdownParserReady()`.
- Workspace images are read over session RPC. Relay, SSH and local sockets expose no HTTP endpoint.
- Keep native link variants color-only. Other styles stop paths from wrapping.

## Native selection limits

- Selection stops at a Mermaid diagram. A diagram in a list or quote renders outside it until the library has a native block renderer.
- iOS table cells are not selectable. Android selects within one cell.
- A raster image at the start of a paragraph becomes a block on native, even with text after it. Only a native library change and a new app build can fix it.

## LaTeX math

This fork keeps its own math rules: `\(...\)`, `\[...\]` and `$$...$$` render as formulas, single-dollar text stays literal, and a formula may touch a word. `MarkdownRenderer` runs `adaptMathSource` (`utils/markdown-math.ts`) before the streaming stabilizer. It replaces each formula outside code with a `$paseomathN$` or `$$paseomathN$$` placeholder and escapes every other `$`. It then calls `useMarkdownSource` with `adaptMath: false`, because upstream's `components/markdown/math.ts` would accept `$...$`, escape a placeholder that touches a word, and turn `math` fences into formulas. In the fork, `math`, `latex` and `tex` fences stay code. Other `useMarkdownSource` callers and upstream's tests keep upstream's adapter. The vendored `md4c.c` accepts a dollar span next to an alphanumeric character, so the placeholder parses as math in every position.

On web and Electron, the fork's `renderers.math` (`components/markdown/math/web-renderer.web.tsx`) looks up the placeholder and renders MathJax SVG (`utils/math-svg.ts`). The library still loads KaTeX lazily for a document that contains math, but draws no KaTeX output while a custom math renderer is set. The SVG wrapper carries `MARKDOWN_COPY_MATH_SOURCE_ATTRIBUTE`, and selection and quote copy restore the formula with its original delimiters. Upstream's `[data-math-source]` restoration and its `.katex-mathml` filtering still run for KaTeX output. Chat Find ignores `.katex-mathml`, `annotation`, and `annotation-xml` nodes.

On iOS and Android, `restoreNativeMathSource` puts the TeX back into the placeholders after source normalization, and native views render with RaTeX (`enableMath: true` in `packages/app/package.json`). F-Droid builds (`PASEO_FDROID_BUILD=1`) disable native RaTeX in Gradle and `postinstall.mjs`, falling back to raw LaTeX. On 32-bit `x86` Android devices without `libratex_ffi.so`, the math views catch `Throwable` and render raw LaTeX text.

While streaming, `streaming.ts` keeps open `$$`, `\[`, and `math` fences in the unsealed tail so equations never split across blocks. Incomplete inline and display math stays withheld or literal until its closing delimiter arrives. The renderer adapts each sealed part on its own; `streaming.test.ts` checks that no sealed part splits a formula the fork's adapter renders.

## The fork

`packages/react-native-enriched-markdown` is our unpublished fork of [enriched-markdown](https://github.com/software-mansion/enriched-markdown). Keep the package name, because autolinking, Gradle and CocoaPods use it.

- Metro, Vitest and TypeScript load `lib/`, not `src/`. A JavaScript change edits both.
- Codegen output (`android/generated`, `ios/generated`) is checked in. Regenerate both after a spec change.
- The web WASM parser is checked in, under `src/web/wasm` and `lib/module/web/wasm`. After a parser change, rebuild it with `cpp/wasm/build.sh`, `OUT_DIR` set to `src/web/wasm`, in `emscripten/emsdk:4.0.10`, with `-s GROWABLE_ARRAYBUFFERS=0` removed. Then regenerate the `lib/module` copy.
- Do not add `packages/core` or a root `vendor/`. Upstream build scripts detect them and assume upstream's monorepo.
- CI does not build native code or run the fork's Robolectric suites. Run `npm run test:android --workspace=@getpaseo/app` for Android changes.
- Some changes are backports ([#924](https://github.com/software-mansion/enriched-markdown/pull/924), [#1012](https://github.com/software-mansion/enriched-markdown/pull/1012), [#1015](https://github.com/software-mansion/enriched-markdown/pull/1015), [#1023](https://github.com/software-mansion/enriched-markdown/pull/1023)). An upstream sync that includes one takes upstream's code.

## GPUI bridge

- Do not hash re-serialized props. `serde_json` and `folly::toJson` write floats differently, so measure and render would never share a layout.
- Do not lower the cache count limit below the number of views a chat can mount. A resize measures them all in turn.
- After touching the bridge or shadow node, run `desktop/cpp/tests/run-sanitized.sh <address|thread> <rn-gpui cmake build dir>`.

## Verification

Follow [QA](qa.md) and [mobile testing](mobile-testing.md). Check chat, file preview, plan and pull request content on iOS, Android and web.
