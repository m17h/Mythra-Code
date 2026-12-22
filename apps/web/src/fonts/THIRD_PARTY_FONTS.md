# Fonts bundled with Mythra Code

Mythra ships these fonts so that it looks the same on every computer. All of them are licensed under the
**SIL Open Font License 1.1**; each folder holds its font's copyright notice and licence (`OFL.txt`), and
every font file carries both in its own metadata too.

| Font | Folder | Copyright | Source | File |
| --- | --- | --- | --- | --- |
| Figtree | `figtree/` | 2022 The Figtree Project Authors | Google Fonts, `ofl/figtree` | subset, variable 400–700, with italic |
| Inter | `inter/` | 2020 The Inter Project Authors | Google Fonts, `ofl/inter` | subset, variable 400–700 at optical size 14, with italic |
| Geist | `geist/` | 2024 The Geist Project Authors | Google Fonts, `ofl/geist` | subset, variable 400–700, with italic |
| Open Sans | `open-sans/` | 2020 The Open Sans Project Authors | Google Fonts, `ofl/opensans` | subset, variable 400–700 at normal width, with italic |
| IBM Plex Sans | `ibm-plex-sans/` | 2017 IBM Corp. | IBM/plex, `@ibm/plex-sans@1.3.6` | unmodified: 400, 500, 600 and 400 italic |
| Atkinson Hyperlegible Next | `atkinson-hyperlegible-next/` | 2020–2024 The Atkinson Hyperlegible Next Project Authors | Google Fonts, `ofl/atkinsonhyperlegiblenext` | subset, variable 400–700, with italic |
| Source Serif 4 | `source-serif-4/` | 2014 The Source Serif 4 Project Authors | Google Fonts, `ofl/sourceserif4` | subset, variable 400–700 at optical size 14, with italic |
| Literata | `literata/` | 2017 The Literata Project Authors | Google Fonts, `ofl/literata` | subset, variable 400–700 at optical size 14, with italic |
| Cascadia Mono, Cascadia Code | `cascadia/` | 2019–present Microsoft Corporation | microsoft/cascadia-code, v2407.24 | unmodified, variable 200–700 |
| JetBrains Mono | `jetbrains-mono/` | 2020 The JetBrains Mono Project Authors | Google Fonts, `ofl/jetbrainsmono` | subset, variable 400–700 |
| Fira Code | `fira-code/` | 2014–2020 The Fira Code Project Authors | Google Fonts, `ofl/firacode` | subset, variable 400–700 |
| Geist Mono | `geist-mono/` | 2024 The Geist Project Authors | Google Fonts, `ofl/geistmono` | subset, variable 400–700 |
| IBM Plex Mono | `ibm-plex-mono/` | 2017 IBM Corp. | IBM/plex, `@ibm/plex-mono@2.5.0` | unmodified: 400, 500 and 600 |

"Google Fonts" is `github.com/google/fonts` at commit `ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9`.

**Never subset a font that has a Reserved Font Name for the name we use** (Cascadia Code, Plex, and Adobe's
Source Sans and Source Code): the licence then forbids calling the result by that name. Those ship as their
makers released them.

## How the subsets were made

With fontTools 4.69.1: `instancer` limits the axes (`wght=400:700`, and `opsz=14` or `wdth=100` where
there is one), then `pyftsubset` keeps the characters below and writes WOFF2, with `--name-IDs='*'`
`--name-languages='*'` (so the copyright and licence stay in the file) and
`--layout-features+=tnum,lnum,pnum,onum,zero,case`.

```
U+0000-052F, U+1E00-1FFF, U+2000-23FF, U+2500-27BF, U+E0A0-E0D7, U+FB00-FB04, U+FEFF, U+FFFD
```

That is Latin, Greek and Cyrillic, punctuation, arrows, maths, box drawing and Powerline symbols, as far
as each font has them.
