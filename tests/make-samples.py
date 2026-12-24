#!/usr/bin/env python3
"""Generate OCR test samples + ground truth into tests/samples/.

Needs: Pillow (with libraqm for Bangla/Arabic shaping), reportlab for the
text-layer PDFs (pip install --target .pylibs reportlab), Noto Bengali and
Noto Naskh Arabic fonts. Samples are test fixtures only, not shipped.
"""
import json
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '.pylibs'))
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.join(os.path.dirname(__file__), 'samples')
os.makedirs(OUT, exist_ok=True)

BN = '/usr/share/fonts/truetype/noto/NotoSerifBengali-Regular.ttf'
BN_B = '/usr/share/fonts/truetype/noto/NotoSerifBengali-Bold.ttf'
BN_SANS = '/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf'
AR = '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf'
AR_B = '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Bold.ttf'
EN = '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf'
EN_B = '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf'
for f in (BN, BN_B, AR, AR_B, EN, EN_B):
    if not os.path.exists(f):
        sys.exit(f'missing font: {f}')

W = 1654  # A4 @200dpi-ish width
MARGIN = 130
truth = {}


def wrap(draw, text, font, max_w, rtl=False):
    words, lines, cur = text.split(), [], ''
    for w in words:
        trial = f'{cur} {w}'.strip()
        if draw.textlength(trial, font=font) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def render_page(blocks, path, bg=(255, 255, 255), fg=(20, 20, 20)):
    """blocks: list of dicts {text, font, size, gap, rtl, align}"""
    img = Image.new('RGB', (W, 2339), bg)
    d = ImageDraw.Draw(img)
    y = MARGIN
    for b in blocks:
        font = ImageFont.truetype(b['font'], b['size'])
        lines = []
        for para in b['text'].split('\n'):
            lines += wrap(d, para, font, W - 2 * MARGIN, b.get('rtl')) or ['']
        for line in lines:
            if b.get('rtl'):
                d.text((W - MARGIN, y), line, font=font, fill=fg,
                       anchor='ra', direction='rtl', language='ar')
            elif b.get('align') == 'center':
                d.text((W / 2, y), line, font=font, fill=fg, anchor='ma')
            else:
                d.text((MARGIN, y), line, font=font, fill=fg, anchor='la')
            y += int(b['size'] * 1.55)
        y += b.get('gap', 30)
    img = img.crop((0, 0, W, min(2339, y + MARGIN)))
    img.save(path)
    return img


# ---------------- Bangla ----------------
bn_heading = 'বাংলাদেশের নদী'
bn_para = ('বাংলাদেশ একটি নদীমাতৃক দেশ। এখানে প্রায় সাতশো নদী রয়েছে। '
           'পদ্মা, মেঘনা ও যমুনা এ দেশের প্রধান নদী। কৃষক মাঠে ধান চাষ করে '
           'এবং জেলে নদীতে মাছ ধরে। বর্ষাকালে নদীর পানি বেড়ে যায়।')
bn_list = 'প্রধান নদীসমূহ:\n- পদ্মা নদী\n- মেঘনা নদী\n- যমুনা নদী'
render_page([
    {'text': bn_heading, 'font': BN_B, 'size': 64, 'gap': 50},
    {'text': bn_para, 'font': BN, 'size': 46, 'gap': 40},
    {'text': bn_list, 'font': BN, 'size': 46},
], f'{OUT}/bangla.png')
truth['bangla.png'] = f'{bn_heading}\n{bn_para}\n{bn_list}'

# Photo-like: rotated, noisy, lower contrast, JPEG
img = Image.open(f'{OUT}/bangla.png').convert('RGB')
img = img.rotate(1.3, expand=True, fillcolor=(235, 232, 225), resample=Image.BICUBIC)
px = img.load()
random.seed(7)
for _ in range(26000):
    x, y = random.randrange(img.width), random.randrange(img.height)
    r, g, b = px[x, y]
    n = random.randint(-38, 38)
    px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)), max(0, min(255, b + n)))
img = img.filter(ImageFilter.GaussianBlur(0.7))
# wash out contrast like a phone photo in poor light
img = img.point(lambda v: int(70 + v * 0.72))
img.save(f'{OUT}/bangla-photo.jpg', quality=72)
truth['bangla-photo.jpg'] = truth['bangla.png']

# ---------------- English ----------------
en_heading = 'The Water Cycle'
en_para = ('Water evaporates from rivers, lakes and seas. It rises into the '
           'sky and forms clouds. When the clouds become heavy, rain falls '
           'back to the ground. This process is called the water cycle.')
en_list = 'Main steps:\n- Evaporation\n- Condensation\n- Precipitation'
render_page([
    {'text': en_heading, 'font': EN_B, 'size': 60, 'gap': 50},
    {'text': en_para, 'font': EN, 'size': 44, 'gap': 40},
    {'text': en_list, 'font': EN, 'size': 44},
], f'{OUT}/english.png')
truth['english.png'] = f'{en_heading}\n{en_para}\n{en_list}'

# ---------------- Mixed Bangla + English ----------------
mix_bn = 'কম্পিউটার বিজ্ঞান আজকের যুগে খুবই গুরুত্বপূর্ণ একটি বিষয়।'
mix_en = 'A computer can process data very fast and accurately.'
mix_bn2 = 'আমরা প্রতিদিন মোবাইল ফোন ও ইন্টারনেট ব্যবহার করি।'
render_page([
    {'text': 'প্রযুক্তি ও আমরা', 'font': BN_B, 'size': 60, 'gap': 50},
    {'text': mix_bn, 'font': BN, 'size': 46, 'gap': 26},
    {'text': mix_en, 'font': EN, 'size': 44, 'gap': 26},
    {'text': mix_bn2, 'font': BN, 'size': 46},
], f'{OUT}/mixed.png')
truth['mixed.png'] = f'প্রযুক্তি ও আমরা\n{mix_bn}\n{mix_en}\n{mix_bn2}'

# ---------------- Arabic, no diacritics ----------------
ar_heading = 'العلم نور'
ar_para = ('العلم نور والجهل ظلام. القراءة مفتاح المعرفة والحكمة. '
           'من طلب العلم بصدق وصل إلى هدفه. الكتاب صديق وفي لا يخون صاحبه أبدا.')
ar_list = 'فوائد القراءة:\n١. زيادة المعرفة\n٢. قوة التفكير\n٣. سعة الخيال'
render_page([
    {'text': ar_heading, 'font': AR_B, 'size': 72, 'gap': 50, 'rtl': True},
    {'text': ar_para, 'font': AR, 'size': 54, 'gap': 40, 'rtl': True},
    {'text': ar_list, 'font': AR, 'size': 54, 'rtl': True},
], f'{OUT}/arabic.png')
truth['arabic.png'] = f'{ar_heading}\n{ar_para}\n{ar_list}'

# ---------------- Arabic with full diacritics (harakat) ----------------
ar_vocal = ('بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ\n'
            'الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ\n'
            'الرَّحْمَٰنِ الرَّحِيمِ مَالِكِ يَوْمِ الدِّينِ')
render_page([
    {'text': ar_vocal, 'font': AR, 'size': 64, 'rtl': True, 'gap': 20},
], f'{OUT}/arabic-diacritics.png')
truth['arabic-diacritics.png'] = ar_vocal

# ---------------- Arabic + English ----------------
render_page([
    {'text': ar_heading, 'font': AR_B, 'size': 68, 'gap': 44, 'rtl': True},
    {'text': ar_para, 'font': AR, 'size': 52, 'gap': 36, 'rtl': True},
    {'text': 'Knowledge is light, and reading is the key to wisdom.',
     'font': EN, 'size': 42},
], f'{OUT}/arabic-english.png')
truth['arabic-english.png'] = (
    f'{ar_heading}\n{ar_para}\nKnowledge is light, and reading is the key to wisdom.')

# ---------------- PDFs ----------------
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas

pdfmetrics.registerFont(TTFont('BnSerif', BN))
pdfmetrics.registerFont(TTFont('BnSerif-Bold', BN_B))
pdfmetrics.registerFont(TTFont('ArNaskh', AR))
pdfmetrics.registerFont(TTFont('EnSerif', EN))
pdfmetrics.registerFont(TTFont('EnSerif-Bold', EN_B))

# Text-type PDF (real text layer), 2 pages. NOTE: reportlab does no complex
# shaping, so Bangla/Arabic glyphs may look broken visually, but the embedded
# Unicode text layer is exact -- which is what the extraction path reads.
c = rl_canvas.Canvas(f'{OUT}/text.pdf', pagesize=A4)
pw, ph = A4
y = ph - 80
c.setFont('BnSerif-Bold', 22); c.drawString(60, y, bn_heading); y -= 44
c.setFont('BnSerif', 14)
# manual lines (exact strings, so ground truth is exact)
bn_lines = [
    'বাংলাদেশ একটি নদীমাতৃক দেশ। এখানে প্রায় সাতশো নদী রয়েছে।',
    'পদ্মা, মেঘনা ও যমুনা এ দেশের প্রধান নদী।',
    'কৃষক মাঠে ধান চাষ করে এবং জেলে নদীতে মাছ ধরে।',
]
for line in bn_lines:
    c.drawString(60, y, line); y -= 26
y -= 16
c.setFont('EnSerif', 13)
en_lines = [
    'Water evaporates from rivers, lakes and seas.',
    'It rises into the sky and forms clouds.',
]
for line in en_lines:
    c.drawString(60, y, line); y -= 24
c.showPage()
y = ph - 80
c.setFont('EnSerif-Bold', 20); c.drawString(60, y, en_heading); y -= 40
c.setFont('EnSerif', 13)
for line in ['When the clouds become heavy, rain falls back to the ground.',
             'This process is called the water cycle.']:
    c.drawString(60, y, line); y -= 24
c.save()
truth['text.pdf'] = (bn_heading + '\n' + ' '.join(bn_lines) + '\n' + ' '.join(en_lines)
                     + '\n' + en_heading
                     + '\nWhen the clouds become heavy, rain falls back to the ground. '
                       'This process is called the water cycle.')

# Arabic text-type PDF (extraction-order test)
c = rl_canvas.Canvas(f'{OUT}/arabic-text.pdf', pagesize=A4)
y = ph - 90
c.setFont('ArNaskh', 20)
ar_lines = ['العلم نور والجهل ظلام', 'القراءة مفتاح المعرفة والحكمة']
for line in ar_lines:
    c.drawRightString(pw - 60, y, line); y -= 40
c.setFont('EnSerif', 13)
c.drawString(60, y - 10, 'Knowledge is light.')
c.save()
truth['arabic-text.pdf'] = '\n'.join(ar_lines) + '\nKnowledge is light.'

# Scanned/image-only PDF (no text layer): embed the mixed page image
Image.open(f'{OUT}/mixed.png').convert('RGB').save(
    f'{OUT}/scanned.pdf', resolution=200.0)
truth['scanned.pdf'] = truth['mixed.png']

# Mixed PDF: page 1 text layer, page 2 scanned Arabic image
c = rl_canvas.Canvas(f'{OUT}/mixed.pdf', pagesize=A4)
y = ph - 80
c.setFont('BnSerif-Bold', 22); c.drawString(60, y, bn_heading); y -= 44
c.setFont('BnSerif', 14)
for line in bn_lines:
    c.drawString(60, y, line); y -= 26
c.showPage()
c.drawImage(f'{OUT}/arabic.png', 0, 0, width=pw, height=ph, preserveAspectRatio=True)
c.save()
truth['mixed.pdf'] = (bn_heading + '\n' + ' '.join(bn_lines) + '\n' + truth['arabic.png'])

with open(f'{OUT}/ground-truth.json', 'w', encoding='utf-8') as f:
    json.dump(truth, f, ensure_ascii=False, indent=2)
print('samples:', ', '.join(sorted(os.listdir(OUT))))
