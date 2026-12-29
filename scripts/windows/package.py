"""生成 Windows x64 预览 ZIP 和可选 MSI，不签名、不上传。"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

# 复用 Mac 流程已验证的运行文件白名单与同一套版本编号，不依赖 dmgbuild 或 Xcode。
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'macos'))
from dmg import PROJECT, VERSION, git, build_number, check, digest, payload, verify_payload, publish


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--electron-zip', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=PROJECT / 'release')
    parser.add_argument('--msi', action='store_true', help='另外构建当前用户 MSI')
    args = parser.parse_args()
    check(sys.platform == 'win32' and os.environ.get('PROCESSOR_ARCHITECTURE') == 'AMD64', '需要 Windows x64')
    check(not git('status', '--porcelain'), '请先提交工作树改动')
    commit = git('rev-parse', 'HEAD')
    build = build_number(commit)
    target = args.output.resolve()
    target.mkdir(parents=True, exist_ok=True)
    name = f'Corvix-{build}-{commit[:7]}-win32-x64-preview.zip'
    check(not (target/name).exists() and not (target/(name + '.sha256')).exists(), '已存在同名产物或摘要')
    with tempfile.TemporaryDirectory(dir=target) as temp:
        tmp = Path(temp)
        src, dist = tmp/'src', tmp/'Corvix'
        subprocess.run(['git', 'archive', '--format=zip', '-o', tmp/'src.zip', commit], cwd=PROJECT, check=True)
        with ZipFile(tmp/'src.zip') as z:
            z.extractall(src)
        meta = json.loads((src/'package.json').read_bytes())
        lock = json.loads((src/'package-lock.json').read_bytes())
        check(VERSION.fullmatch(meta['version']) and meta['version'] == lock['version'] ==
              lock['packages']['']['version'], '版本不一致')
        for cmd in [['npm.cmd','ci','--offline','--ignore-scripts','--no-fund','--no-audit'],
                    ['npm.cmd','run','build'], ['node','scripts/windows/build-host.cjs']]:
            subprocess.run(cmd, cwd=src, check=True)
        checksums = json.loads((src/'node_modules/electron/checksums.json').read_bytes())
        key = 'electron-v' + meta['devDependencies']['electron'] + '-win32-x64.zip'
        with args.electron_zip.open('rb') as source:
            import hashlib
            hash_value = hashlib.sha256()
            for block in iter(lambda: source.read(1 << 20), b''):
                hash_value.update(block)
            check(hash_value.hexdigest() == checksums[key], 'Windows 运行时摘要不符')
            source.seek(0)
            with ZipFile(source) as z:
                z.extractall(dist)
        (dist/'electron.exe').rename(dist/'Corvix.exe')
        if (dist/'electron_wer.dll').exists():
            (dist/'electron_wer.dll').rename(dist/'Corvix_wer.dll')
        resources = dist/'resources'
        (resources/'default_app.asar').unlink()
        app = resources/'app'
        expected = payload(src, app, commit)
        # 同一产品版本可以有多个构建，用户核对覆盖升级时需要与 MSI 一致的三段编号。
        package = app/'package.json'
        info = json.loads(package.read_bytes())
        info['windowsBuild'] = build
        package.write_text(json.dumps(info, indent=2) + '\n', encoding='utf-8')
        expected['package.json'] = digest(package)
        host = app/'runtime/CorvixHost.exe'
        host.write_bytes((src/'.cache/CorvixHost.exe').read_bytes())
        expected['runtime/CorvixHost.exe'] = digest(host)
        verify_payload(resources, expected)
        with ZipFile(tmp/name,'x',compression=ZIP_DEFLATED,compresslevel=5) as z:
            for f in dist.rglob('*'):
                if f.is_file():
                    z.write(f, f.relative_to(tmp))
        with ZipFile(tmp/name) as z:
            check(z.testzip() is None and 'Corvix/Corvix.exe' in z.namelist(),'预览包不完整')
        if args.msi:
            from installer import build_msi
            build_msi(dist, build, commit, meta['version'], target)
        print(name, publish(tmp/name,target/name))


if __name__ == '__main__':
    main()
