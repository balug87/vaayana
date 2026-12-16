# Third-party notices

This file lists the third-party code Vaayana ships, by feature.

## Optional local semantic matching

Verified 10 November 2026 against the primary files below and installed package metadata, and re-verified 15 December 2026 for the Transformers.js 4.3.2 runtime update. No model weights were downloaded during this source/license inspection. The application starts model requests only after explicit consent and online-access permission.

### Pinned components

| Component | Version/revision | Verified license declaration |
| --- | --- | --- |
| `Xenova/all-MiniLM-L6-v2` ONNX conversion and tokenizer files | `751bff37182d3f1213fa05d7196b954e230abad9` | Pinned model repository README declares `license: apache-2.0`; applies to the repository artifacts. |
| Upstream `sentence-transformers/all-MiniLM-L6-v2` | Identified upstream by conversion README | Upstream model README declares `license: apache-2.0`, language English. |
| Transformers.js | `@huggingface/transformers@4.3.2` | Published versioned LICENSE is Apache-2.0, unchanged from the retained copy. Runtime checks this exact wrapper version. |
| ONNX Runtime Web | `1.31.0-dev.20260914-8d85527a0` | Exact upstream revision LICENSE is MIT, unchanged from the retained copy; published package metadata agrees. |
| `onnxruntime-common` | `1.30.0` (hoisted copy; `onnxruntime-web` has its own nested `1.31.0-dev.20260911-2a43ec07e`) | Package metadata declares MIT; the package ships no LICENSE file and is part of the ONNX Runtime project covered by the retained MIT copy. Transformers.js 4.3.2 imports its `Tensor` class without declaring the dependency, so the bundled copy depends on npm's hoisting. |
| `@huggingface/tokenizers` | `0.2.0` | Published package LICENSE is Apache-2.0, the same text as the retained copy. New in Transformers.js 4 and bundled into the model worker for tokenization. |
| `@huggingface/jinja` | Installed `0.5.11`, lockfile records exact resolution | Published package LICENSE is MIT. Retained because the wrapper bundle can include tokenizer/chat-template support even though this app has no chatbot. |

Tokenizer/configuration assets (`tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json`) come from the same pinned conversion repository; no separate tokenizer LICENSE file is advertised there. The repository's explicit Apache-2.0 designation is the evidence, not an invented per-file license. Its tokenizer configuration identifies `BertTokenizer`. Retain the model/repository attribution and Apache license when redistributing these files.

The Apache-2.0 model designation and runtime MIT grant do not certify model quality, provenance of all training examples, recommendation accuracy, or suitability for medical decisions. No blanket legal warranty is made.

### Primary evidence

- Conversion model card at pinned revision: https://huggingface.co/Xenova/all-MiniLM-L6-v2/raw/751bff37182d3f1213fa05d7196b954e230abad9/README.md
- Pinned tokenizer configuration: https://huggingface.co/Xenova/all-MiniLM-L6-v2/raw/751bff37182d3f1213fa05d7196b954e230abad9/tokenizer_config.json
- Artifact inventory and hashes (inspect the pinned revision for future builds): https://huggingface.co/api/models/Xenova/all-MiniLM-L6-v2?blobs=true
- Upstream model card: https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/raw/main/README.md
- Wrapper versioned LICENSE: https://raw.githubusercontent.com/huggingface/transformers.js/4.3.2/LICENSE
- Wrapper package version/dependency metadata: https://registry.npmjs.org/@huggingface/transformers/4.3.2
- Runtime exact-revision LICENSE: https://raw.githubusercontent.com/microsoft/onnxruntime/8d85527a0/LICENSE
- Runtime exact-revision third-party notices: https://raw.githubusercontent.com/microsoft/onnxruntime/8d85527a0/ThirdPartyNotices.txt
- Jinja primary published LICENSE: `node_modules/@huggingface/jinja/LICENSE` (copied alongside these notices).

### Copies retained for distribution

- `licenses/APACHE-2.0.txt`: full license copied unchanged from the installed pinned Transformers.js package; also supplies the license text for the Apache-designated model artifacts and `@huggingface/tokenizers`.
- `licenses/ONNX_RUNTIME_MIT.txt`: exact upstream runtime MIT license text and Microsoft copyright.
- `licenses/ONNX_RUNTIME_THIRD_PARTY_NOTICES.txt`: full upstream notice pack for the pinned runtime revision, deliberately retained without pruning. It describes the upstream product broadly; inclusion is not a claim that every listed component is compiled into Vaayana's browser WASM artifact.
- `licenses/HUGGINGFACE_JINJA_MIT.txt`: unchanged published Jinja package license.

Include these notices/license copies with redistributed source and built assets, retaining upstream copyright/attribution and any additional notices supplied by the exact packages. No upstream files are modified. If model/runtime artifacts or package versions change, repeat the check, update copies and preserve any required modification notices. A future distribution review must cover additional dependencies/binaries introduced by changes; this document is not a clearance for arbitrary future models or packages.

### Actual execution and footprint boundary

The app uses a dedicated browser worker, CPU WebAssembly, q8 ONNX weights, mean pooling, normalized 384-dimensional vectors, and a 256-wordpiece token limit. It does not generate prose or use a remote inference service. It reads only supplied metadata/interests for reranking; the service never transmits them for inference.

The selected ONNX weight file is **22,972,370 bytes**. Tokenizer/configuration files are approximately **712,802 bytes**. The pinned runtime's local WASM (ONNX Runtime's asyncify build, which Transformers.js 4 pairs with its WebGPU bundle; Vaayana still runs it on the CPU) is **26,861,777 bytes**, with **53,057 bytes** of module glue, plus application worker code. These are inspected artifact sizes, not a measured complete network transfer or peak memory requirement. The interface must say approximately 51 MB plus worker overhead unless a specific built release is measured. Cache/HTTP compression and browser caching affect actual transfer.

WASM/module assets are bundled as local build assets, not loaded from an unpinned runtime CDN. The model is requested from Hugging Face at the pinned commit only after consent. The site host sees runtime asset requests; the model host sees model downloads/IP information. No diary text is sent.

Model removal terminates the worker, drops in-memory vectors and deletes only `vaayana-semantic-*` Cache Storage entries. Browser-managed HTTP caches may retain application/runtime assets; do not claim that browser-wide network caches or third-party server logs are wiped. Books, notes, tags, goals and backups are not removed by this control.

## Barcode reader for Scan barcode

Verified 16 December 2026 against the installed package, its published metadata and the upstream license files below. Browsers with a BarcodeDetector that reads EAN-13 (for example Chrome on Android) use it and never download this reader. Elsewhere, including Safari on iPhone, the reader is downloaded from this site only when the reader taps **Scan barcode**. It is not in the offline precache and is never loaded from a CDN.

### Pinned components

| Component | Version/revision | Verified license declaration |
| --- | --- | --- |
| `zxing-wasm` (reader build) | `zxing-wasm@3.1.9`, exact version in `package.json` | Published package LICENSE is MIT (Copyright (c) 2023 Ze-Zheng Wu). Supplies the JavaScript wrapper and `zxing_reader.wasm`. |
| ZXing-C++ | The revision compiled into `zxing-wasm@3.1.9` | Upstream LICENSE is Apache-2.0, the same text as the retained Apache copy. It is the barcode decoder inside the WASM file. |
| stb_image | The copy compiled into `zxing_reader.wasm` | Upstream LICENSE offers MIT (Copyright (c) 2017 Sean Barrett) or public domain. Its PNG and JPEG messages are present in the WASM. Vaayana passes camera frames as pixels, so this image decoder is linked but not used. |
| Emscripten runtime | The version that built `zxing-wasm@3.1.9` | MIT or University of Illinois/NCSA. Supplies the JavaScript glue in the `barcode-reader` chunk and the C runtime (musl-based) in the WASM. |
| musl libc | As included by that Emscripten version | MIT, per musl's COPYRIGHT file. |
| LLVM libc++ and libc++abi | As included by that Emscripten version | Apache-2.0 with LLVM exceptions. The C++ standard library linked into the WASM. |

### Primary evidence

- Package metadata and LICENSE: https://registry.npmjs.org/zxing-wasm/3.1.9 and `node_modules/zxing-wasm/LICENSE`
- ZXing-C++ LICENSE: https://raw.githubusercontent.com/zxing-cpp/zxing-cpp/master/LICENSE
- stb LICENSE: https://raw.githubusercontent.com/nothings/stb/master/LICENSE
- Emscripten LICENSE: https://raw.githubusercontent.com/emscripten-core/emscripten/main/LICENSE
- musl COPYRIGHT: https://git.musl-libc.org/cgit/musl/plain/COPYRIGHT
- LLVM libc++ LICENSE: https://raw.githubusercontent.com/llvm/llvm-project/main/libcxx/LICENSE.TXT

### Copies retained for distribution

- `licenses/ZXING_WASM_MIT.txt`: unchanged published `zxing-wasm` license.
- `licenses/APACHE-2.0.txt`: also supplies the Apache-2.0 text for ZXing-C++.
- `licenses/STB_MIT_OR_PUBLIC_DOMAIN.txt`: unchanged upstream stb license.
- `licenses/EMSCRIPTEN_MIT_NCSA.txt`: unchanged upstream Emscripten license.
- `licenses/MUSL_COPYRIGHT.txt`: unchanged upstream musl copyright and license.
- `licenses/LLVM_LIBCXX_APACHE_2.0_LLVM_EXCEPTION.txt`: unchanged upstream libc++ license.

### Size and network boundary

The `barcode-reader` chunk is about 43 kB (14 kB compressed) and `zxing_reader.wasm` is 958,792 bytes (about 416 kB compressed); these are the sizes in the built release, not measured transfers. Both come from this site under its base path, so the Content Security Policy needs no new host: `connect-src 'self'` covers the WASM download and `'wasm-unsafe-eval'` was already allowed for the optional model. Camera frames are read on the device. No picture or barcode leaves the browser; only the ISBN search that follows a scan does, as described in the README.
