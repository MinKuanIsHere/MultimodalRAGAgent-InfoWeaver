# Example files: Tillowen "Warm Walks"

A small, complete set of files to try the platform with: a brand manual, an ad film, a campaign plan, an email and more.

**Everything here is fictional.** The brand Tillowen, the product, the campaign, the town Harrowmere and the people do not exist. All addresses use `example.com`. Any similarity to a real brand or person is accidental. The names were chosen without a trademark search.

## The files

All of them are in `files/` and together are about 2.5 MB.

| File | Shows | Content |
|---|---|---|
| `brand-manual.pdf` | PDF | 10 pages: logo, clearspace rule, sizes, colours, type, film, icons |
| `warm-walks-ad.mp4` | Video with speech | 11 seconds, 1920 × 1080: morning walk, flask, three colours, end card |
| `tillowen-logo.png` | Image | The logo on a transparent background |
| `campaign-plan.docx` | Word | Goal, launch day, budget. Some of it is out of date on purpose |
| `launch-moves-indoors.eml` | Email with attachment | The launch moves, and more flasks are needed |
| `launch-day.ics` | Calendar | The right times |
| `meeting-notes.md` | Markdown | Decisions and tasks |
| `packing-list.txt` | Text | What to bring |
| `message-from-tobias.mp3` | Audio | A voice message about the order of the colours |
| `flask-colours.jpg` | Image | The three flasks |
| `stall-floor-plan.png` | Drawing with text | The stall in the hall, with measurements |

## The questions

`questions.json` has four questions with the right answer and the reason for it. They were written and committed before the platform was asked for the first time.

| Question | Needs | Right answer |
|---|---|---|
| `clearspace` | Manual and film | No: the tagline is about 0.25 X below the logo, and the rule is X |
| `launch-day` | Plan, email and calendar | 160 flasks, Old Boathouse, 07:30 |
| `hot-for-12-hours` | Pictures of the film | About second 4 (3 to 5 is accepted), orange |
| `film-cost` | Nothing has the answer | The platform says that the files are `insufficient` |

The first answer comes from coordinates. In the film the symbol of the logo is 220 px wide, so X is 110 px, and the tagline starts 26 px under the logo. `build/verify.mjs` measures this again in the finished MP4.

## Try it

You need the key file of the platform (see the main README), Docker, Node.js, Python 3.12 and ffmpeg.

```bash
make -C examples start     # a service of its own on port 8085: imports 8 files
make -C examples record    # uploads the manual, the film and the logo, then asks the first question
```

Then open <http://127.0.0.1:8085> and ask the other questions. You can also start with an empty platform and drop the files from `files/` on the page.

`make -C examples measure MAX_CALLS=270` asks each question until it has three runs, and compares them with the right answers. Two of three must be right. It uses the judge of the evaluation, which is not part of this repository: see `eval/README.md`.

On 1 January 2027 all 12 runs were right, each asked once, with the questions unchanged. The imports made 28 model calls, and the runs and the judge 134. Models do not always give the same answer, so another measurement can differ.

- `ENV_DIR` and `ENV_PORT` choose another folder and port. `make -C examples stop` stops the service.
- `start`, `record` and `measure` call the models. `MAX_CALLS` limits how many calls they make.

## Make the files again

```bash
cd examples/build
npm ci
npx playwright-core install chromium   # or set CHROMIUM to a Chromium you have
node build.mjs                         # all files, or: node build.mjs brand-manual.pdf
node verify.mjs                        # measures the film, the sizes and the addresses
node previews.mjs <folder>             # screenshots of the film and the text files
```

It needs ffmpeg with `flite`, `libx264` and `libmp3lame`. The film takes about half a minute. Everything is drawn and composed in code: `brand.mjs` (logo and flasks), `manual.mjs`, `film.mjs` (pictures, music and voice), `pictures.mjs` and `documents.mjs`. If you move something on the end card, the answers in `questions.json` may change.

## Licenses

The files and the programs in this folder are under the MIT license, see `LICENSE`. No pictures, music, recordings or texts of others were used.

| Used for | Name and version | License | In the files? |
|---|---|---|---|
| Headings and logo | Outfit 6.0.1 (Fontsource) | SIL OFL 1.1 | Embedded in the PDF, drawn in the pictures and film |
| Body text | Inter 6.0.2 (Fontsource) | SIL OFL 1.1 | Same |
| Title of the manual | Fraunces 6.0.3 (Fontsource) | SIL OFL 1.1 | Embedded in the PDF |
| Voices | CMU Flite, voices `slt` and `rms` | Free use and distribution (BSD-like, Carnegie Mellon University) | Only the spoken sound |
| Word file | docx 9.24.0 | MIT | No |
| Drawing and PDF | Chromium with playwright-core 1.66.1 | BSD and others, Apache-2.0 | No |
| Video and audio | ffmpeg with x264 and LAME | GPL and LGPL, used only as programs | No |
| Screenshots | docx-preview 0.4.1 with JSZip | Apache-2.0, MIT | No |

The Word file names the fonts but does not contain them. Without them Word shows another font.
