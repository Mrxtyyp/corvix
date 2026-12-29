"""仅供一次性 Windows CI 生成升级基线。使用上个预览提交的真实应用，不触及用户数据。"""
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

from installer import build_msi
from dmg import PROJECT, check, digest

BASE = 'c5bfde40d114ef02593c9648a728faff8886cd46'


def main():
    check(sys.platform == 'win32' and os.getenv('GITHUB_ACTIONS') == 'true', '仅限 Windows CI')
    root = Path(os.environ['RUNNER_TEMP']) / 'corvix-baseline'
    root.mkdir()
    # 完整 Git 历史保证基线编号一致。工作树和产物均随临时运行器回收。
    repo = root/'source'
    subprocess.run(['git', 'worktree', 'add', '--detach', repo, BASE], cwd=PROJECT, check=True)
    subprocess.run([sys.executable, '-B', 'scripts/windows/package.py',
                    '--electron-zip', str(Path(sys.argv[1]).resolve())], cwd=repo, check=True)
    archive, = (repo/'release').glob('*-win32-x64-preview.zip')
    check(archive.with_suffix('.zip.sha256').read_text().strip() == digest(archive)+'  '+archive.name, '基线摘要不符')
    with ZipFile(archive) as z:
        z.extractall(root)
    dist = root/'Corvix'
    # 加一份只属于旧 MSI 的资源，确认覆盖安装能移除旧清单中的文件。
    (dist/'resources/app/dist/assets/old-only.js').write_text('// CI baseline\n')
    build_msi(dist, archive.name.split('-')[1], BASE, '0.2.0-beta.1', root)


if __name__ == '__main__':
    main()
