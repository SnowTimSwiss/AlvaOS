#!/usr/bin/env python3
"""Writes LICENCES.txt next to this file: every third-party crate of the computer app (all systems),
the fonts inside it, and their licence texts. Run after Cargo.lock changed:

    cargo fetch && python3 app/package/licences.py

`cargo test` fails while a crate of Cargo.lock is missing from the file."""

import json
import os
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..')
NAMES = ('LICENSE', 'LICENCE', 'COPYING', 'COPYRIGHT', 'NOTICE', 'UNLICENSE')


def read(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        return '\n'.join(line.rstrip() for line in f.read().strip().splitlines())


def licence_files(folder):
    found = []
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if name.upper().startswith(NAMES) and os.path.isfile(path) and not name.endswith(('.rs', '.toml')):
            found.append(path)
        elif name.upper() == 'LICENSES' and os.path.isdir(path):
            found += [os.path.join(path, n) for n in sorted(os.listdir(path))]
    return found


def main():
    out = subprocess.run(['cargo', 'metadata', '--format-version', '1', '--locked'], cwd=ROOT,
                         check=True, capture_output=True, text=True).stdout
    crates = sorted((p for p in json.loads(out)['packages'] if p['source']), key=lambda p: (p['name'], p['version']))
    texts = {}      # text -> crates it came with
    without = []    # crates that ship no licence file
    fonts = None
    for crate in crates:
        folder = os.path.dirname(crate['manifest_path'])
        label = f"{crate['name']} {crate['version']}"
        files = licence_files(folder)
        for path in files:
            # The same text laid out differently is printed once.
            text = read(path)
            texts.setdefault(' '.join(text.split()), (text, []))[1].append(label)
        if not files:
            without.append(crate)
        if crate['name'] == 'epaint_default_fonts':
            fonts = os.path.join(folder, 'fonts')

    lines = ['AlvaOS for computers: third-party software and fonts', '=' * 52, '',
             'The app is built from the Rust crates below and carries the fonts of the egui toolkit.',
             'Source code of each crate: https://crates.io/crates/<name>/<version>.', '',
             'Crates', '------', '']
    lines += [f"{c['name']} {c['version']}: {c['license'] or 'see its licence file below'}" for c in crates]

    lines += ['', '', 'Fonts', '-----', '',
              'Ubuntu (Ubuntu Font Licence 1.0), Noto Emoji (SIL Open Font License 1.1), Hack (MIT and Bitstream',
              'Vera), emoji-icon-font (MIT), egui icons. Their licences:', '']
    for name in ('UFL.txt', 'OFL.txt', 'Hack-Regular.txt', 'emoji-icon-font-mit-license.txt', 'egui-icons.txt'):
        lines += [f'--- {name} ---', '', read(os.path.join(fonts, name)), '']

    # Crates without a file of their own: the text of the licence they name, taken from a crate that
    # has it, with their authors.
    def standard(crate_name, file):
        folder = next(os.path.dirname(c['manifest_path']) for c in crates if c['name'] == crate_name)
        return read(os.path.join(folder, file))

    lines += ['', 'Crates that ship no licence file', '--------------------------------', '',
              'Their authors, as they name them; the texts of MIT, Apache 2.0 and the Boost licence follow.', '']
    for c in without:
        authors = ', '.join(c['authors']) or f"the {c['name']} developers"
        lines.append(f"{c['name']} {c['version']} ({c['license']}): Copyright (c) {authors}")
    mit = standard('tokio', 'LICENSE')
    mit = mit[mit.index('Permission is hereby granted'):]
    lines += ['', '--- MIT ---', '', mit, '', '--- Apache-2.0 ---', '', standard('serde', 'LICENSE-APACHE'), '',
              '--- BSL-1.0 ---', '', standard('error-code', 'LICENSE')]

    lines += ['', '', 'Licence files of the crates', '---------------------------']
    for text, users in sorted(texts.values(), key=lambda item: item[1]):
        lines += ['', '', '=' * 78, 'With: ' + ', '.join(dict.fromkeys(users)), '=' * 78, '', text]

    with open(os.path.join(HERE, 'LICENCES.txt'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')
    print(f'{len(crates)} crates, {len(texts)} licence texts, {len(without)} without a file')


if __name__ == '__main__':
    main()
