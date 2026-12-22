# Third-Party Notices

This project includes third-party software components.

## Lucide Icons

- Name: Lucide
- Source: https://lucide.dev
- Repository: https://github.com/lucide-icons/lucide
- License: ISC

Copyright (c) for Lucide contributors.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

## iroh and iroh-ffi (AlvaOS Link)

Used by the Link daemon on the NAS (the `iroh` Python package) and by the Android app (the generated Kotlin binding `iroh_ffi.kt` and the native library built from iroh-ffi v1.1.0). Copyright n0, Inc.; licensed under the MIT License or the Apache License 2.0, at your option. https://github.com/n0-computer/iroh-ffi

## python-fido2 (passkeys)

Shipped in the AlvaOS package in `/opt/alvaos/vendor` (version 1.2.0), used to read and check passkeys. https://github.com/Yubico/python-fido2 . BSD 2-Clause (text below); parts are under the Apache License 2.0 and the Mozilla Public License 2.0, whose texts ship with the library in `vendor/fido2-1.2.0.dist-info/`.

```
Copyright (c) 2018 Yubico AB
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above
    copyright notice, this list of conditions and the following
    disclaimer in the documentation and/or other materials provided
    with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Desktop app (Rust)

The desktop app (`desktop/`) is built from Rust libraries. The main ones for its window, tray and system integration, with the licence each declares:

| Library | Used for | Licence |
|---|---|---|
| egui, eframe (https://github.com/emilk/egui) | the window | MIT or Apache-2.0 |
| winit | windows and input | Apache-2.0 |
| ksni | tray icon on Linux | Unlicense |
| tray-icon, muda | tray icon and menu on Windows and macOS | MIT or Apache-2.0 |
| rfd | file dialogs | MIT |
| open | opening links and folders | MIT |
| auto-launch | start with the computer | MIT |
| ashpd | desktop portals on Linux | MIT |
| winresource (build only) | Windows icon and version | MIT |
| fuser | files on demand on Linux | MIT |
| cloud-filter | cloud folders on Windows | MIT |
| notify | watching sync folders | CC0-1.0 |
| keyring | the system's key store | MIT or Apache-2.0 |
| iroh | AlvaOS Link | MIT or Apache-2.0 |

The fonts shipped inside egui (`epaint_default_fonts`) have their own licences: Ubuntu (Ubuntu Font Licence 1.0), Noto Emoji (SIL Open Font License 1.1), Hack (MIT and Bitstream Vera licence) and emoji-icon-font (MIT).

The other libraries are under permissive licences (mostly MIT or Apache-2.0); `option-ext` and `attohttpc` are under the Mozilla Public License 2.0, and `webpki-roots` / `webpki-root-certs` (certificate lists) under CDLA-Permissive-2.0. `cargo metadata` in `desktop/` lists every library with its licence and source.
