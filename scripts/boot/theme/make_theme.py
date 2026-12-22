#!/usr/bin/env python3
"""Draws the boot menu pictures (needs python3-pil and the DejaVu fonts).
Run it after changing colours; the PNG files are kept in the repository."""
import os

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
BACKGROUND, RAISED, PRIMARY, TEXT = '#0f1115', '#1e222a', '#6ea8fe', '#e8eaee'
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'


def main():
    image = Image.new('RGB', (1024, 768), BACKGROUND)
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(FONT, 56)
    left, right = 'Alva', 'OS'
    x = (1024 - draw.textlength(left + right, font=font)) / 2
    draw.text((x, 140), left, font=font, fill=TEXT)
    draw.text((x + draw.textlength(left, font=font), 140), right, font=font, fill=PRIMARY)
    image.save(os.path.join(HERE, 'background.png'), optimize=True)
    Image.new('RGB', (8, 8), RAISED).save(os.path.join(HERE, 'select_c.png'))
    Image.new('RGB', (8, 8), BACKGROUND).save(os.path.join(HERE, 'terminal_c.png'))


if __name__ == '__main__':
    main()
