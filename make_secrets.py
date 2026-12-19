"""Create sanflix.env with random Sanflix secrets. Values are never printed.

Open the file yourself to read the viewing password you share with friends. The file is
excluded from Git; keep the viewing password and signing secret private.
"""
import os
import secrets
import sys

PATH = os.environ.get('SANFLIX_ENV_FILE') or os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sanflix.env')


def main():
    try:
        with open(PATH, 'x', encoding='utf-8') as stream:
            stream.write('# Sanflix secrets. Keep private; never commit or share this file.\n')
            stream.write(f'SANFLIX_VIEW_PASSWORD={secrets.token_urlsafe(18)}\n')
            stream.write(f'SANFLIX_SECRET_KEY={secrets.token_hex(32)}\n')
            stream.write('\n# Optional display name for this instance.\n# SANFLIX_APP_NAME=Sanflix\n')
    except FileExistsError:
        print(f'{PATH} already exists and was left unchanged.')
        return 1
    print(f'Created {PATH}')
    print('It holds SANFLIX_VIEW_PASSWORD and SANFLIX_SECRET_KEY.')
    print('Open it to read the viewing password to share.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
