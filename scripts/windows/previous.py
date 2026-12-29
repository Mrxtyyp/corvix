"""仅供一次性 Windows CI 生成升级基线。使用上个预览提交的真实应用，不触及用户数据。"""
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

from installer import add, author, build_msi, compile_msi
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
    build = archive.name.split('-')[1]
    manifest = dist/'resources/app/package.json'
    info = json.loads(manifest.read_bytes())
    # 初版 ZIP 的清单尚未记录内部构建号，用当时的文件名补上 CI 基线所需的字段。
    info['windowsBuild'] = build
    manifest.write_text(json.dumps(info), encoding='utf-8')
    build_msi(dist, build, BASE, '0.2.0-beta.1', root)

    # 仅在独立合成包中注入晚失败，正式安装清单没有故障选项。
    rollback(root)


def rollback(root):
    xml = fixture(root, '255.99.99')
    product = xml.find('{*}Product')
    sequence = product.find('{*}InstallExecuteSequence')
    add(product,'CustomAction',Id='TestRollback',Error='Deliberate CI rollback')
    add(sequence,'Custom',Action='TestRollback',After='RemoveExistingProducts').text = 'CXOLDER'
    compile_msi(xml, root/'rollback.msi')


def fixture(root, build):
    tiny = root/'rollback-sample'
    for name in ('Corvix.exe', 'resources/app/package.json', 'resources/app/runtime/main.cjs',
                 'resources/app/runtime/CorvixHost.exe'):
        path = tiny/name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(b'CI rollback fixture')
    return author(tiny,build,'0'*40,'0.2.0-beta.1')


if __name__ == '__main__':
    if sys.argv[1:] == ['--dialog-test']:
        check(os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted', '仅供一次性 Windows CI')
        temp = Path(os.environ['RUNNER_TEMP'])
        compile_msi(fixture(temp, '200.5.18'), temp/'dialog.msi')
        compile_msi(fixture(temp, '200.5.19'), temp/'next.msi')
        rollback(temp)
    else:
        main()
