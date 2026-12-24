#!/usr/bin/env python3
"""Generate HARDER, photo-like OCR test samples + ground truth.

Companion to make-samples.py (clean samples). These imitate what a phone
actually produces: rotation/skew, shadow and uneven-lighting gradients,
blur, JPEG artefacts, low contrast, small dense print, conjunct-heavy
Bangla, numbers/punctuation, two-column layout, screenshot-like UI text
(light and dark mode), sideways photos, and scanned/mixed/multi-page PDFs.

Output: tests/samples/hard-* files, tests/samples/ground-truth-hard.json
and tests/samples/hard-manifest.json (file -> {lang, kind, note}).
Deterministic: fixed seeds, no randomness without a seed.

Needs: Pillow with libraqm (Bangla/Arabic shaping), reportlab in .pylibs,
Noto Bengali / Naskh Arabic / DejaVu fonts. Test fixtures only, not shipped.
"""
import io
import json
import math
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '.pylibs'))
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageEnhance

OUT = os.path.join(os.path.dirname(__file__), 'samples')
os.makedirs(OUT, exist_ok=True)

F = '/usr/share/fonts/truetype/noto/'
BN = F + 'NotoSerifBengali-Regular.ttf'
BN_B = F + 'NotoSerifBengali-Bold.ttf'
BN_SANS = F + 'NotoSansBengali-Regular.ttf'
BN_SANS_B = F + 'NotoSansBengali-Bold.ttf'
AR = F + 'NotoNaskhArabic-Regular.ttf'
AR_B = F + 'NotoNaskhArabic-Bold.ttf'
AR_SANS = F + 'NotoSansArabic-Regular.ttf'
EN = '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf'
EN_B = '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf'
EN_SANS = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
EN_SANS_B = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
for f in (BN, BN_B, BN_SANS, AR, AR_B, EN, EN_B, EN_SANS):
    if not os.path.exists(f):
        sys.exit(f'missing font: {f}')

truth = {}
manifest = {}


def wrap(draw, text, font, max_w):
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


def render(blocks, width=1654, margin=120, bg=(255, 255, 255), fg=(18, 18, 18),
           line_factor=1.55, height=None):
    """blocks: [{text, font, size, gap, rtl, align, fg}] -> PIL image (cropped)."""
    img = Image.new('RGB', (width, height or 3400), bg)
    d = ImageDraw.Draw(img)
    y = margin
    for b in blocks:
        font = ImageFont.truetype(b['font'], b['size'])
        color = b.get('fg', fg)
        for para in b['text'].split('\n'):
            for line in wrap(d, para, font, width - 2 * margin) or ['']:
                if b.get('rtl'):
                    d.text((width - margin, y), line, font=font, fill=color,
                           anchor='ra', direction='rtl', language='ar')
                elif b.get('align') == 'center':
                    d.text((width / 2, y), line, font=font, fill=color, anchor='ma')
                else:
                    d.text((margin, y), line, font=font, fill=color, anchor='la')
                y += int(b['size'] * line_factor)
        y += b.get('gap', 28)
    if height is None:
        img = img.crop((0, 0, width, min(img.height, y + margin)))
    return img


# ---------------- photo-effect helpers (all deterministic) ----------------

def lighting_gradient(img, dark_corner=0.55, direction='diag'):
    """Multiply brightness by a smooth gradient: one corner in shadow."""
    w, h = img.size
    small = Image.new('L', (64, 64))
    px = small.load()
    for j in range(64):
        for i in range(64):
            if direction == 'diag':
                t = (i + j) / 126.0          # top-left bright, bottom-right dark
            elif direction == 'left':
                t = i / 63.0
            else:
                t = j / 63.0
            px[i, j] = int(255 * (1 - (1 - dark_corner) * t))
    mask = small.resize((w, h), Image.BICUBIC)
    black = Image.new('RGB', (w, h), (0, 0, 0))
    return Image.composite(img, black, mask)


def shadow_band(img, strength=0.45):
    """A soft diagonal shadow band across the middle, like a hand shadow."""
    w, h = img.size
    small = Image.new('L', (128, 128), 255)
    px = small.load()
    for j in range(128):
        for i in range(128):
            d = abs((i / 127.0) * 0.7 + (j / 127.0) * 0.7 - 0.72)
            px[i, j] = int(255 * (1 - strength * math.exp(-(d * d) / 0.012)))
    mask = small.resize((w, h), Image.BICUBIC)
    black = Image.new('RGB', (w, h), (0, 0, 0))
    return Image.composite(img, black, mask)


def add_noise(img, amount=16, seed=11):
    random.seed(seed)
    px = img.load()
    for _ in range(img.width * img.height // 9):
        x, y = random.randrange(img.width), random.randrange(img.height)
        r, g, b = px[x, y]
        n = random.randint(-amount, amount)
        px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)),
                    max(0, min(255, b + n)))
    return img


def jpeg_roundtrip(img, quality=55):
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=quality)
    buf.seek(0)
    return Image.open(buf).convert('RGB').copy()


def photo(img, angle=0.0, blur=0.8, quality=58, dark=0.6, seed=11,
          contrast=1.0, brightness=1.0, band=False, bg=(232, 228, 218)):
    """Turn a clean page into a phone-photo-like page."""
    if angle:
        img = img.rotate(angle, expand=True, fillcolor=bg, resample=Image.BICUBIC)
    img = lighting_gradient(img, dark_corner=dark)
    if band:
        img = shadow_band(img)
    if contrast != 1.0:
        img = ImageEnhance.Contrast(img).enhance(contrast)
    if brightness != 1.0:
        img = ImageEnhance.Brightness(img).enhance(brightness)
    if blur:
        img = img.filter(ImageFilter.GaussianBlur(blur))
    img = add_noise(img, 14, seed)
    return jpeg_roundtrip(img, quality)


def save(img, name, lang, note, text, quality=None):
    path = os.path.join(OUT, name)
    if name.endswith('.jpg'):
        img.save(path, quality=quality or 80)
    else:
        img.save(path)
    truth[name] = text
    manifest[name] = {'lang': lang, 'kind': 'pdf' if name.endswith('.pdf') else 'image',
                      'note': note}
    print(f'{name:32s} {img.width}x{img.height}  {note}')


# ---------------- 1. Bangla photo: conjuncts, dense, rotated, shadow ----------------
bn_hard_heading = 'শিক্ষা ও প্রযুক্তি'
bn_hard = ('বিশ্ববিদ্যালয়ের শিক্ষার্থীরা প্রতিদিন গ্রন্থাগারে অধ্যয়ন করে। '
           'জ্ঞান অর্জনের জন্য পরিশ্রম অত্যন্ত প্রয়োজন। স্বাস্থ্য সচেতনতা '
           'বৃদ্ধির লক্ষ্যে সরকার বিভিন্ন কর্মসূচি গ্রহণ করেছে। '
           'কৃষিক্ষেত্রে আধুনিক প্রযুক্তির ব্যবহার উৎপাদন বাড়িয়েছে। '
           'পরীক্ষায় সাফল্য পেতে হলে নিয়মিত অনুশীলন করতে হবে।')
bn_hard_list = 'গুরুত্বপূর্ণ বিষয়সমূহ:\n১. বাংলা ব্যাকরণ\n২. গণিত ও বিজ্ঞান\n৩. ইংরেজি সাহিত্য'
img = render([
    {'text': bn_hard_heading, 'font': BN_B, 'size': 62, 'gap': 46},
    {'text': bn_hard, 'font': BN, 'size': 45, 'gap': 38},
    {'text': bn_hard_list, 'font': BN, 'size': 45},
], bg=(250, 247, 238))
img = photo(img, angle=2.6, blur=0.9, quality=52, dark=0.52, seed=21, band=True)
save(img, 'hard-bn-photo.jpg', 'ben', 'rotated 2.6deg, shadow band+gradient, blur, jpeg52',
     f'{bn_hard_heading}\n{bn_hard}\n{bn_hard_list}')

# ---------------- 2. Bangla small dense print ----------------
bn_small = ('আমাদের দেশের অর্থনীতি কৃষিনির্ভর। ধান, পাট, চা ও গম প্রধান ফসল। '
            'নদীবিধৌত পলিমাটি ফসল উৎপাদনের জন্য উপযোগী। বর্ষার পানি জমিতে '
            'পলি ফেলে মাটিকে উর্বর করে তোলে। কৃষকেরা ভোরবেলা মাঠে যায় এবং '
            'সারাদিন কঠোর পরিশ্রম করে। ফসল কাটার মৌসুমে গ্রামে উৎসবের আমেজ '
            'দেখা যায়। নতুন ধানের পিঠা খেয়ে সবাই আনন্দ করে। '
            'সরকার কৃষকদের জন্য সহজ শর্তে ঋণের ব্যবস্থা করেছে।')
img = render([
    {'text': 'কৃষি ও অর্থনীতি', 'font': BN_B, 'size': 40, 'gap': 30},
    {'text': bn_small, 'font': BN, 'size': 30, 'gap': 10},
], width=1240, margin=80, line_factor=1.5)
img = jpeg_roundtrip(img.filter(ImageFilter.GaussianBlur(0.5)), 70)
save(img, 'hard-bn-small.jpg', 'ben', 'small dense print 30px @1240w, slight blur+jpeg',
     f'কৃষি ও অর্থনীতি\n{bn_small}')

# ---------------- 3. Bangla conjunct-heavy + shear skew ----------------
bn_conj = ('ক্ষত্রিয় বংশের রাজপুত্র সিংহাসনে বসিলেন। তাঁহার স্ত্রী পুত্রবধূকে '
           'আশীর্বাদ করিলেন। গ্রন্থাগারে রক্ষিত পাণ্ডুলিপিগুলো অত্যন্ত মূল্যবান। '
           'শিক্ষক ছাত্রদের ব্যাকরণের সূত্র ব্যাখ্যা করিলেন। '
           'বিশ্ববিদ্যালয়ের অধ্যাপক গবেষণাপত্র প্রকাশ করিয়াছেন। '
           'কৃষ্ণচূড়া গাছের ডালে পাখিরা বাসা বাঁধিয়াছে।')
img = render([
    {'text': 'যুক্তাক্ষরের অনুশীলন', 'font': BN_B, 'size': 56, 'gap': 40},
    {'text': bn_conj, 'font': BN, 'size': 44},
], bg=(248, 246, 240))
# shear (perspective-ish skew): x' = x + 0.035*y
w, h = img.size
img = img.transform((w + int(h * 0.04), h), Image.AFFINE, (1, -0.035, int(h * 0.035), 0, 1, 0),
                    resample=Image.BICUBIC, fillcolor=(238, 235, 226))
img = photo(img, angle=-1.2, blur=0.7, quality=60, dark=0.72, seed=31)
save(img, 'hard-bn-conjunct.jpg', 'ben', 'conjunct-heavy, shear skew, rotated -1.2deg',
     f'যুক্তাক্ষরের অনুশীলন\n{bn_conj}')

# ---------------- 4. English photo ----------------
en_hard_heading = 'Climate and Rivers'
en_hard = ('Bangladesh is a land of rivers. Every year the monsoon brings '
           'heavy rain and the rivers overflow their banks. Farmers depend '
           'on this water for their crops, but floods also destroy homes '
           'and roads. Scientists are studying how the climate is changing '
           'so that people can prepare for the future.')
img = render([
    {'text': en_hard_heading, 'font': EN_B, 'size': 58, 'gap': 44},
    {'text': en_hard, 'font': EN, 'size': 43},
], bg=(250, 248, 242))
img = photo(img, angle=-2.1, blur=0.9, quality=54, dark=0.55, seed=41, band=True)
save(img, 'hard-en-photo.jpg', 'eng', 'rotated -2.1deg, shadow, blur, jpeg54',
     f'{en_hard_heading}\n{en_hard}')

# ---------------- 5. English small dense + numbers/punctuation ----------------
en_small = ('The library opens at 9:30 in the morning and closes at 8:45 at '
            'night. Students can borrow up to 5 books for 14 days. A late fee '
            'of 2.50 taka is charged for each extra day. For example, if a '
            'book is 3 days late, the fee is 7.50 taka. Please keep your '
            'library card (ID no. 2024-118) with you at all times; without '
            'it, borrowing is not allowed. Questions? Call 01712-345678 or '
            'write to library@example.edu.bd for help.')
img = render([
    {'text': 'Library Rules', 'font': EN_B, 'size': 38, 'gap': 28},
    {'text': en_small, 'font': EN_SANS, 'size': 29},
], width=1240, margin=80, line_factor=1.5)
img = jpeg_roundtrip(img.filter(ImageFilter.GaussianBlur(0.5)), 68)
save(img, 'hard-en-small.jpg', 'eng', 'small dense sans, numbers/punct/phone/email',
     f'Library Rules\n{en_small}')

# ---------------- 6. Arabic photo ----------------
ar_hard_heading = 'القراءة والتعلم'
ar_hard = ('القراءة غذاء العقل والروح. يقرأ الطالب الكتب في المكتبة كل يوم '
           'ويتعلم أشياء جديدة عن العالم. المعلم يشرح الدرس بصبر ويجيب عن '
           'أسئلة الطلاب. من جد وجد ومن زرع حصد. العلم في الصغر كالنقش على '
           'الحجر لا يزول أبدا.')
img = render([
    {'text': ar_hard_heading, 'font': AR_B, 'size': 66, 'gap': 44, 'rtl': True},
    {'text': ar_hard, 'font': AR, 'size': 52, 'rtl': True},
], bg=(250, 247, 238))
img = photo(img, angle=2.3, blur=0.9, quality=54, dark=0.55, seed=51, band=True)
save(img, 'hard-ar-photo.jpg', 'ara', 'rotated 2.3deg, shadow, blur, jpeg54',
     f'{ar_hard_heading}\n{ar_hard}')

# ---------------- 7. Arabic small dense ----------------
ar_small = ('ذهب الولد إلى المدرسة في الصباح الباكر. كان الجو جميلا والشمس '
            'مشرقة. لعب الأطفال في الحديقة بعد الدرس ثم رجعوا إلى بيوتهم. '
            'في المساء قرأت الأم قصة لأبنائها قبل النوم. القصة كانت عن '
            'طائر صغير تعلم الطيران وحلق فوق الجبال والأنهار.')
img = render([
    {'text': 'قصة قصيرة', 'font': AR_B, 'size': 46, 'gap': 30, 'rtl': True},
    {'text': ar_small, 'font': AR, 'size': 36, 'rtl': True},
], width=1240, margin=80, line_factor=1.6)
img = jpeg_roundtrip(img.filter(ImageFilter.GaussianBlur(0.5)), 68)
save(img, 'hard-ar-small.jpg', 'ara', 'small dense Arabic 36px @1240w',
     f'قصة قصيرة\n{ar_small}')

# ---------------- 8. Two-column newspaper layout ----------------
col1_head = 'নগর জীবন'
col1 = ('ঢাকা শহরে প্রতিদিন লক্ষ লক্ষ মানুষ যাতায়াত করে। বাস, রিকশা ও '
        'মেট্রোরেল প্রধান বাহন। যানজট শহরের বড় সমস্যা। নতুন সড়ক ও সেতু '
        'নির্মাণে যাতায়াত সহজ হচ্ছে।')
col2_head = 'City News'
col2 = ('The new metro line opened last week. Thousands of passengers now '
        'travel across the city in twenty minutes. Officials say more '
        'stations will open next year.')
W2, H2 = 1754, 1240
img = Image.new('RGB', (W2, H2), (252, 250, 244))
d = ImageDraw.Draw(img)
for x0, head, body, hf, bf, size in [
        (90, col1_head, col1, BN_B, BN, 40),
        (W2 // 2 + 60, col2_head, col2, EN_B, EN, 38)]:
    d.text((x0, 80), head, font=ImageFont.truetype(hf, 52), fill=(15, 15, 15), anchor='la')
    y = 190
    font = ImageFont.truetype(bf, size)
    for line in wrap(d, body, font, W2 // 2 - 170):
        d.text((x0, y), line, font=font, fill=(25, 25, 25), anchor='la')
        y += int(size * 1.55)
d.line([(W2 // 2, 80), (W2 // 2, H2 - 80)], fill=(170, 170, 170), width=3)
img = photo(img, angle=0.8, blur=0.6, quality=66, dark=0.8, seed=61)
save(img, 'hard-twocolumn.jpg', 'ben+eng', 'two-column bn/en newspaper, divider line',
     f'{col1_head}\n{col1}\n{col2_head}\n{col2}')

# ---------------- 9. Screenshot-like UI, light mode ----------------
ui_lines = [
    ('Settings', EN_SANS_B, 44, (20, 20, 20)),
    ('Wi-Fi connected to HomeNet', EN_SANS, 34, (60, 60, 60)),
    ('বাংলা ভাষা নির্বাচন করা হয়েছে', BN_SANS, 36, (30, 30, 30)),
    ('Battery: 87% - about 9 hours left', EN_SANS, 34, (60, 60, 60)),
    ('আপডেট পাওয়া গেছে: সংস্করণ 2.5.1', BN_SANS, 36, (30, 30, 30)),
    ('Storage used 41.2 GB of 128 GB', EN_SANS, 34, (60, 60, 60)),
]
img = Image.new('RGB', (1080, 1500), (245, 246, 248))
d = ImageDraw.Draw(img)
d.rectangle([0, 0, 1080, 130], fill=(15, 118, 110))
d.text((48, 38), 'Local OCR', font=ImageFont.truetype(EN_SANS_B, 46),
       fill=(255, 255, 255), anchor='la')
y = 210
for text, font_path, size, color in ui_lines:
    d.rounded_rectangle([40, y - 18, 1040, y + size + 34], radius=22,
                        fill=(255, 255, 255), outline=(215, 218, 222), width=2)
    d.text((72, y), text, font=ImageFont.truetype(font_path, size), fill=color, anchor='la')
    y += size + 86
img = jpeg_roundtrip(img, 82)
save(img, 'hard-screenshot.jpg', 'ben+eng', 'light UI screenshot, cards, small sans',
     'Local OCR\n' + '\n'.join(t for t, *_ in ui_lines))

# ---------------- 10. Screenshot-like UI, dark mode (white on black) ----------------
dark_lines = [
    ('Messages', EN_SANS_B, 46),
    ('আসসালামু আলাইকুম, কেমন আছো?', BN_SANS, 38),
    ('The meeting starts at 4:00 PM tomorrow.', EN_SANS, 34),
    ('বইটা পড়া শেষ হলে জানিও।', BN_SANS, 38),
    ('See you at the library on Friday.', EN_SANS, 34),
]
img = Image.new('RGB', (1080, 1400), (16, 17, 20))
d = ImageDraw.Draw(img)
y = 90
for text, font_path, size in dark_lines:
    d.text((56, y), text, font=ImageFont.truetype(font_path, size),
           fill=(238, 240, 243), anchor='la')
    y += size + 74
img = jpeg_roundtrip(img, 82)
save(img, 'hard-screenshot-dark.jpg', 'ben+eng', 'dark mode screenshot, inverted text',
     '\n'.join(t for t, *_ in dark_lines))

# ---------------- 11. Mixed numbers / dates / prices ----------------
mix_num = ('আজ ২৪ ডিসেম্বর ২০২৬, বৃহস্পতিবার। সকাল ১০:৩০ টায় সভা শুরু হবে। '
           'বইটির দাম ৪৫০ টাকা, তবে ছাড়ে ৩৬০ টাকায় পাওয়া যাচ্ছে (২০% ছাড়)। '
           'যোগাযোগ: 01712-345678, ইমেইল: info@example.com। '
           'পরীক্ষার ফলাফল: গণিতে ৯২/১০০, বাংলায় ৮৮/১০০, ইংরেজিতে ৮৫/১০০।')
img = render([
    {'text': 'নোটিশ', 'font': BN_B, 'size': 58, 'gap': 42},
    {'text': mix_num, 'font': BN, 'size': 44},
], bg=(250, 248, 240))
img = photo(img, angle=1.4, blur=0.7, quality=60, dark=0.68, seed=71)
save(img, 'hard-mixed-numbers.jpg', 'ben+eng', 'bn digits, dates, prices, phone, email, rotated',
     f'নোটিশ\n{mix_num}')

# ---------------- 12. Low contrast faint print ----------------
faint = ('পুরনো বইয়ের পৃষ্ঠা হলুদ হয়ে গেছে। কালি হালকা হয়ে যাওয়ায় '
         'অক্ষরগুলো পড়তে কষ্ট হয়। তবুও বইটির প্রতিটি পৃষ্ঠায় লুকিয়ে আছে '
         'অনেক স্মৃতি ও জ্ঞান। যত্ন করে রাখলে বই অনেক বছর টিকে থাকে।')
img = render([
    {'text': 'পুরনো বই', 'font': BN_B, 'size': 56, 'gap': 40, 'fg': (150, 148, 140)},
    {'text': faint, 'font': BN, 'size': 44, 'fg': (158, 155, 146)},
], bg=(238, 234, 222), fg=(158, 155, 146))
img = photo(img, angle=0.0, blur=0.6, quality=64, dark=0.85, seed=81)
save(img, 'hard-lowcontrast.jpg', 'ben', 'faint gray print on yellowed paper',
     f'পুরনো বই\n{faint}')

# ---------------- 13. Sideways photo (rotated 90 degrees) ----------------
side = ('গ্রামের মেলা বসেছে নদীর পাড়ে। নাগরদোলা, মিষ্টির দোকান আর '
        'খেলনার দোকানে ভিড় জমেছে। শিশুরা আনন্দে ঘুরে বেড়াচ্ছে।')
img = render([
    {'text': 'গ্রামের মেলা', 'font': BN_B, 'size': 58, 'gap': 42},
    {'text': side, 'font': BN, 'size': 45},
], bg=(250, 248, 240))
img = img.rotate(-90, expand=True)  # text now runs bottom-to-top
img = photo(img, angle=1.0, blur=0.7, quality=60, dark=0.7, seed=91)
save(img, 'hard-bn-sideways.jpg', 'ben', 'sideways photo (needs 90deg rotation)',
     f'গ্রামের মেলা\n{side}')

# ---------------- 14. Upside-down photo (180 degrees) ----------------
img = render([
    {'text': en_hard_heading, 'font': EN_B, 'size': 58, 'gap': 44},
    {'text': en_hard, 'font': EN, 'size': 43},
], bg=(250, 248, 242))
img = img.rotate(180, expand=True)
img = photo(img, angle=1.2, blur=0.7, quality=60, dark=0.72, seed=95)
save(img, 'hard-en-upsidedown.jpg', 'eng', 'upside-down photo (180deg)',
     f'{en_hard_heading}\n{en_hard}')

# ---------------- PDFs ----------------
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas

pdfmetrics.registerFont(TTFont('BnSerifH', BN))
pdfmetrics.registerFont(TTFont('BnSerifH-Bold', BN_B))
pdfmetrics.registerFont(TTFont('EnSerifH', EN))
pw, ph = A4

# 15. Scanned PDF: the hard Bangla photo as a full page, no text layer.
Image.open(os.path.join(OUT, 'hard-bn-photo.jpg')).convert('RGB').save(
    os.path.join(OUT, 'hard-scanned.pdf'), resolution=200.0)
truth['hard-scanned.pdf'] = truth['hard-bn-photo.jpg']
manifest['hard-scanned.pdf'] = {'lang': 'ben', 'kind': 'pdf',
                                'note': 'scanned PDF of hard-bn-photo'}
print('hard-scanned.pdf                 scanned hard photo page')

# 16. Mixed PDF: p1 text layer (exact), p2 scanned hard English photo,
#     p3 scanned hard Arabic photo.
c = rl_canvas.Canvas(os.path.join(OUT, 'hard-mixed.pdf'), pagesize=A4)
y = ph - 80
c.setFont('BnSerifH-Bold', 22); c.drawString(60, y, bn_hard_heading); y -= 46
c.setFont('BnSerifH', 14)
bn_pdf_lines = [
    'বিশ্ববিদ্যালয়ের শিক্ষার্থীরা প্রতিদিন গ্রন্থাগারে অধ্যয়ন করে।',
    'জ্ঞান অর্জনের জন্য পরিশ্রম অত্যন্ত প্রয়োজন।',
    'পরীক্ষায় সাফল্য পেতে হলে নিয়মিত অনুশীলন করতে হবে।',
]
for line in bn_pdf_lines:
    c.drawString(60, y, line); y -= 28
c.showPage()
c.drawImage(os.path.join(OUT, 'hard-en-photo.jpg'), 0, 0, width=pw, height=ph,
            preserveAspectRatio=True)
c.showPage()
c.drawImage(os.path.join(OUT, 'hard-ar-photo.jpg'), 0, 0, width=pw, height=ph,
            preserveAspectRatio=True)
c.save()
truth['hard-mixed.pdf'] = (bn_hard_heading + '\n' + ' '.join(bn_pdf_lines)
                           + '\n' + truth['hard-en-photo.jpg']
                           + '\n' + truth['hard-ar-photo.jpg'])
manifest['hard-mixed.pdf'] = {'lang': 'ben+eng+ara', 'kind': 'pdf',
                              'note': 'p1 text layer, p2 scanned en photo, p3 scanned ar photo'}
print('hard-mixed.pdf                   text + scanned en + scanned ar')

# 17. Multi-page scanned PDF (4 photo pages) for speed/stability.
pages = ['hard-bn-photo.jpg', 'hard-en-photo.jpg', 'hard-ar-photo.jpg',
         'hard-mixed-numbers.jpg']
c = rl_canvas.Canvas(os.path.join(OUT, 'hard-multipage.pdf'), pagesize=A4)
for name in pages:
    c.drawImage(os.path.join(OUT, name), 0, 0, width=pw, height=ph,
                preserveAspectRatio=True)
    c.showPage()
c.save()
truth['hard-multipage.pdf'] = '\n'.join(truth[n] for n in pages)
manifest['hard-multipage.pdf'] = {'lang': 'ben+eng+ara', 'kind': 'pdf',
                                  'note': '4 scanned photo pages'}
print('hard-multipage.pdf               4 scanned pages')

with open(os.path.join(OUT, 'ground-truth-hard.json'), 'w', encoding='utf-8') as f:
    json.dump(truth, f, ensure_ascii=False, indent=2)
with open(os.path.join(OUT, 'hard-manifest.json'), 'w', encoding='utf-8') as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(f'\n{len(truth)} hard samples written to {OUT}')
