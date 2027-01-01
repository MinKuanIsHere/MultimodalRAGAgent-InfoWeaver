// The office files of the campaign: plan, email, calendar, notes, packing list and voice message.
import { readFileSync, writeFileSync } from 'node:fs';
import { AlignmentType, BorderStyle, Document, Footer, HeadingLevel, ImageRun, PageNumber, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { C } from './brand.mjs';

const hex = (colour) => colour.slice(1);
const FONT = 'Inter';

const text = (content, options = {}) => new Paragraph({ spacing: { after: 140, line: 300 }, children: [new TextRun({ text: content, ...options })] });
const heading = (content) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(content)] });
const bullet = (content) => new Paragraph({ bullet: { level: 0 }, spacing: { after: 70, line: 290 }, children: [new TextRun(content)] });

function table(widths, rows) {
  const line = { style: BorderStyle.SINGLE, size: 4, color: 'D5DEDA' };
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const cell = (content, row, column, total) => new TableCell({
    width: { size: widths[column], type: WidthType.DXA }, margins: { top: 90, bottom: 90, left: 120, right: 120 },
    shading: row === 0 ? { type: ShadingType.CLEAR, color: 'auto', fill: hex(C.pine) } : undefined,
    children: [new Paragraph({
      alignment: column && /^£?\d+$/.test(rows.at(-1)[column]) ? AlignmentType.RIGHT : undefined,
      children: [new TextRun({ text: content, size: 20, bold: row === 0 || total, color: row === 0 ? 'FFFFFF' : undefined })],
    })],
  });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: widths,
    borders: { top: none, left: none, right: none, bottom: line, insideHorizontal: line, insideVertical: none },
    rows: rows.map((cells, row) => new TableRow({
      tableHeader: row === 0, cantSplit: true, children: cells.map((content, column) => cell(content, row, column, cells[0] === 'Total')),
    })),
  });
}

export async function makePlan(target, logoPath) {
  const small = { size: 17, color: '75837F' };
  const document = new Document({
    title: 'Warm Walks campaign plan', creator: 'Tillowen', description: 'Fictional sample document',
    styles: {
      default: {
        document: { run: { font: FONT, size: 21, color: hex(C.ink) } },
        title: { run: { font: 'Outfit', size: 52, bold: true, color: hex(C.pine) }, paragraph: { spacing: { before: 200, after: 60 } } },
        heading1: { run: { font: 'Outfit', size: 28, bold: true, color: hex(C.pine) }, paragraph: { spacing: { before: 340, after: 110 }, keepNext: true, outlineLevel: 0 } },
      },
    },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1150, bottom: 1050, left: 1250, right: 1250 } } },
      footers: { default: new Footer({ children: [new Paragraph({ children: [new TextRun({ text: 'Warm Walks campaign plan, version 1. Page ', ...small }), new TextRun({ children: [PageNumber.CURRENT], ...small })] })] }) },
      children: [
        new Paragraph({ children: [new ImageRun({ type: 'png', data: readFileSync(logoPath), transformation: { width: 190, height: 41 }, altText: { name: 'Logo', title: 'Logo', description: 'Tillowen logo' } })] }),
        new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun('Warm Walks campaign plan')] }),
        text('Version 1, 12 February 2027. Written by Ines, brand lead.', { color: '5D6C67' }),
        heading('Goal'),
        text('Warm Walks introduces the Ember Flask to people who walk early in the morning. We want them to hold one, fill it with tea and take it on a short walk. The campaign runs from 8 to 31 March 2027.'),
        heading('What we make'),
        table([2500, 4300, 2600], [
          ['Item', 'Description', 'Owner'],
          ['Ad film', '11 seconds, for the website and the stall screen', 'Priya, production'],
          ['Launch stall', 'One day, with tea and flasks to buy', 'Tobias, events'],
          ['Posters', '40 posters, size A3, in shops and the library', 'Ines, brand'],
          ['Morning walk', 'Guided walk of 3 km, leaves the stall at 10:00', 'Tobias, events']]),
        heading('Launch day'),
        text('The launch is on Saturday 13 March 2027 in Harrowmere. The stall stands on the Market Square. Setup starts at 08:00 and the stall opens at 09:00. We bring 120 Ember Flasks to sell.'),
        text('The offer on the day is the same as in the film: two Ember Flasks for £38. A single flask costs £22.'),
        table([5000, 2200, 2200], [['Colour', 'Flasks', 'Boxes'], ['Pine', '50', '5'], ['Ember', '40', '4'], ['Slate', '30', '3'], ['Total', '120', '12']]),
        heading('Budget for the launch'),
        table([6400, 3000], [['Cost', 'Amount'], ['Stall hire and power', '£180'], ['Banner, 900 mm logo', '£95'], ['Tea, milk and paper cups', '£60'], ['Posters', '£120'], ['Total', '£455']]),
        text(''),
        text('The ad film is not part of this budget. Priya has a separate contract with the film studio.'),
        heading('How we measure it'),
        bullet('Flasks sold at the launch: at least 80.'),
        bullet('People on the morning walk: 25 or more.'),
        bullet('Visits to the campaign page in March: 6,000.'),
        heading('Risks'),
        bullet('Rain: the Market Square has no roof. Tobias looks for a place indoors.'),
        bullet('Late delivery of the Slate colour: sell Pine and Ember first.'),
      ],
    }],
  });
  writeFileSync(target, await Packer.toBuffer(document));
}

const crlf = (content) => content.replace(/\r?\n/g, '\r\n');

export const CALENDAR = crlf(`BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Tillowen//Warm Walks//EN
CALSCALE:GREGORIAN
METHOD:PUBLISH
BEGIN:VEVENT
UID:setup-20270313@tillowen.example.com
DTSTAMP:20270302T091500Z
DTSTART:20270313T073000Z
DTEND:20270313T090000Z
SUMMARY:Warm Walks launch: setup
LOCATION:Old Boathouse\\, Quay Lane\\, Harrowmere
DESCRIPTION:The side door is open from 07:30. Tobias has the key.
END:VEVENT
BEGIN:VEVENT
UID:launch-20270313@tillowen.example.com
DTSTAMP:20270302T091500Z
DTSTART:20270313T090000Z
DTEND:20270313T150000Z
SUMMARY:Warm Walks launch: stall open
LOCATION:Old Boathouse\\, Quay Lane\\, Harrowmere
DESCRIPTION:The guided walk leaves from the main door at 10:00.
END:VEVENT
BEGIN:VEVENT
UID:review-20270316@tillowen.example.com
DTSTAMP:20270302T091500Z
DTSTART:20270316T140000Z
DTEND:20270316T143000Z
SUMMARY:Warm Walks: what did we learn
LOCATION:Online
END:VEVENT
END:VCALENDAR
`);

const attachment = Buffer.from(CALENDAR).toString('base64').replace(/.{76}/g, '$&\n');
export const EMAIL = crlf(`From: Ines <ines@tillowen.example.com>
To: Tobias <tobias@tillowen.example.com>
Cc: Priya <priya@tillowen.example.com>
Date: Tue, 02 Mar 2027 09:24:00 +0000
Subject: Re: Launch moves indoors
Message-ID: <launch-2@tillowen.example.com>
In-Reply-To: <launch-1@tillowen.example.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="warm-walks"

--warm-walks
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: 8bit

Hi Tobias,

Yes, please book the Old Boathouse. The forecast for the 13th is rain all morning, and the Market Square has no roof. The date stays the same.

The hall is larger than the pitch on the square, and the rowing club brings its own visitors. Please pack 40 more flasks on top of the number in the plan. Take the extra ones in Pine.

I have not changed the campaign plan, so it still shows the old place and the old setup time. The attached calendar file has the right times.

Priya, the screen can stand next to the main door. There is a socket behind it.

Thank you both,
Ines

On Mon, 1 Mar 2027 at 16:40, Tobias wrote:
> The Old Boathouse is free on Saturday the 13th. It costs the same as the
> pitch on the square. Shall I book it? We could get in from half past seven.
> Tobias

--warm-walks
Content-Type: text/calendar; charset=utf-8; name="launch-day.ics"
Content-Disposition: attachment; filename="launch-day.ics"
Content-Transfer-Encoding: base64

${attachment}
--warm-walks--
`);

export const NOTES = `# Warm Walks: weekly meeting

Wednesday 3 March 2027, 10:00 to 10:30
Present: Ines, Tobias, Priya

## Decisions

1. The launch is in the Old Boathouse. Tobias has confirmed the booking.
2. When the plan and the calendar differ, the calendar is right.
3. The stall screen shows the ad film without sound, so Priya adds captions to that version.

## Ad film

- Priya showed the first complete version, 11 seconds long.
- Everybody liked the morning scene and the walker.
- Ines asked for a check of the end card against the brand manual before the film goes online. Nobody has done this yet.

## Launch stall

| Task | Who | Until |
|---|---|---|
| Borrow two folding tables | Tobias | 10 March |
| Print price cards | Ines | 11 March |
| Load the film on the screen | Priya | 12 March |
| Collect the key | Tobias | 12 March |

## Open questions

- Do we offer oat milk? Tobias asks the café next door.
- Who leads the walk if Tobias stays at the stall?
`;

export const PACKING = `WARM WALKS LAUNCH: PACKING LIST
Saturday 13 March 2027

STALL
[ ] 2 folding tables
[ ] Banner and 4 hooks
[ ] Price cards
[ ] Screen, HDMI cable, extension lead of 10 m

TEA
[ ] 3 kettles
[ ] 200 paper cups
[ ] Black tea and mint tea
[ ] Milk, oat milk if we get it

TO SELL
[ ] Flasks: the number in the plan, plus the extra ones from Ines's email
[ ] 80 paper bags
[ ] Card reader, charged, and £50 in change

WALK
[ ] Route on paper, 10 copies
[ ] First aid kit
`;

export const MEMO = 'Hi Ines, this is Tobias. A short message about the colours. The Slate flasks arrive on Friday evening, '
  + 'one day before the launch. So I will put Pine and Ember at the front of the stall, and Slate at the back, near the kettles. '
  + 'Could you please make the price cards in the same order? Thank you, and see you on Saturday.';
