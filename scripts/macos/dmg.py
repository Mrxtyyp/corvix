"""从已提交的干净工作树构建本机内测包或 Developer ID 候选包。本命令从不向公证服务上传。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import tempfile

import signing

PROJECT = Path(__file__).resolve().parents[2]
IDENTIFIER = 'local.quhor.corvix.offline.alpha'
POSITIONS = {'Corvix.app': (158, 179), 'Applications': (482, 179)}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args, cwd=PROJECT):
    subprocess.run(args, cwd=cwd, check=True)


def git(*args):
    return subprocess.check_output(['git', *args], cwd=PROJECT, text=True).strip()


def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def manifest(folder):
    # 允许 Electron 框架原有的内部相对链接，任何越过应用边界的链接都阻断出包。
    folder = folder.resolve(strict=True)
    result = {}
    for f in folder.rglob('*'):
        rel = f.relative_to(folder).as_posix()
        if f.is_symlink():
            link = os.readlink(f)
            check(not os.path.isabs(link) and folder in f.resolve(strict=True).parents, '包内链接越界')
            result[rel] = 'link:' + link
        elif not f.is_dir():
            check(f.is_file() and f.stat().st_nlink == 1, '包内出现非普通文件或硬链接')
            result[rel] = digest(f)
    return result


VERSION = re.compile(r'(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}(?:-(?:beta|rc)\.[1-9][0-9]{0,4})?')
BUILD = re.compile(r'[1-9][0-9]{0,3}(?:\.(?:0|[1-9][0-9]?)){2}')


def build_number(commit):
    # 首段从 200 起，避开已分发的 104.5.x。按完整祖先数计算，合并后也单调递增。
    check(git('rev-parse', '--is-shallow-repository') == 'false', '自动编号要求完整历史')
    count = int(git('rev-list', '--count', commit))
    return f'{200 + count // 10000}.{count // 100 % 100}.{count % 100}'


def payload(src, dest, commit):
    meta = json.loads((src / 'package.json').read_bytes())
    data = {key: meta[key] for key in ('name', 'version', 'private', 'type', 'main')}
    data.update(productName='Corvix', buildCommit=commit)
    files = list((src / 'runtime').glob('*.cjs'))
    files += [src / 'dist/index.html']
    files += list((src / 'dist/assets').iterdir())
    for f in files:
        check(not f.is_symlink() and f.is_file() and not f.name.startswith('.'), '非法应用资源')
        if f.parent.name == 'assets':
            check(f.suffix in ('.js', '.css', '.png', '.svg', '.woff2'), '不允许的界面资源')
        out = dest / f.relative_to(src)
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(f, out)
    # xterm 已编入前端，两端安装包都随附它和尺寸插件的许可证。
    for name in ('xterm', 'addon-fit'):
        if '@xterm/' + name in meta.get('devDependencies', {}):
            shutil.copyfile(src / 'node_modules/@xterm' / name / 'LICENSE', dest / 'runtime' / (name + '-LICENSE.txt'))
    (dest / 'package.json').write_text(json.dumps(data, indent=2) + '\n')
    return manifest(dest)


def verify_payload(resources, expected):
    check(not (resources / 'default_app.asar').exists(), '不能分发 Electron 默认示例')
    app = resources / 'app'
    check((app / 'runtime/main.cjs').is_file() and (app / 'runtime/scheduler.cjs').is_file()
          and (app / 'runtime/preload.cjs').is_file(), '缺少 Corvix 运行入口')
    check(json.loads((app / 'package.json').read_bytes())['main'] == 'runtime/main.cjs', '启动入口不符')
    html = (app / 'dist/index.html').read_text(encoding='utf-8')
    refs = re.findall(r'(?:src|href)="\./(assets/[^"]+)"', html)
    check(any(x.endswith('.js') for x in refs) and any(x.endswith('.css') for x in refs)
          and all('dist/' + x in expected for x in refs), '前端入口缺少脚本或样式')
    check(manifest(app) == expected, '运行文件与干净构建不一致')


def rename(contents, name, identifier, **extra):
    plist = contents / 'Info.plist'
    info = plistlib.loads(plist.read_bytes())
    old = info.get('CFBundleExecutable', info['CFBundleName'])
    (contents / 'MacOS' / old).rename(contents / 'MacOS' / name)
    info.pop('ElectronAsarIntegrity', None)
    # 桌面工作台没有采集设备功能，无需继承 Electron 模板的敏感权限说明和全局网络例外。
    for key in ['NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription',
                'NSBluetoothPeripheralUsageDescription', 'NSCameraUsageDescription',
                'NSMicrophoneUsageDescription', 'NSAppTransportSecurity']:
        info.pop(key, None)
    info.update(CFBundleIdentifier=identifier, CFBundleName=name, CFBundleDisplayName=name,
                CFBundleExecutable=name, **extra)
    plist.write_bytes(plistlib.dumps(info))


def icon(src, temp, target):
    icons = temp / 'app.iconset'
    icons.mkdir()
    for size in (16, 32, 128, 256, 512):
        for zoom, suffix in [(1, ''), (2, '@2x')]:
            side = str(size * zoom)
            run('sips', '-s', 'format', 'png', '-z', side, side, src, '--out',
                icons / f'icon_{size}x{size}{suffix}.png')
    run('iconutil', '-c', 'icns', icons, '-o', target)


def build_app(temp, src, commit, build, archive, identity=None):
    meta = json.loads((src / 'package.json').read_bytes())
    version = meta['version']
    check(VERSION.fullmatch(version), '仅支持正式版或 beta.N / rc.N')
    lock = json.loads((src / 'package-lock.json').read_bytes())
    check(version == lock['version'] == lock['packages']['']['version'], '版本清单不一致')
    electron = meta['devDependencies']['electron']
    checksums = json.loads((src / 'node_modules/electron/checksums.json').read_bytes())
    check(digest(archive) == checksums[f'electron-v{electron}-darwin-arm64.zip'], 'Electron 归档校验失败')
    vendor = temp / 'vendor'
    run('ditto', '-x', '-k', archive, vendor)
    bundle = temp / 'Corvix.app'
    (vendor / 'Electron.app').rename(bundle)
    contents = bundle / 'Contents'
    resources = contents / 'Resources'
    fw = contents / 'Frameworks'
    for file in ['default_app.asar', 'electron.icns']:
        (resources / file).unlink()
    rename(contents, 'Corvix', IDENTIFIER, CFBundleGetInfoString=f'Corvix {version} Alpha · {commit[:7]}',
           CFBundleShortVersionString=version.split('-')[0], CFBundleVersion=build,
           CFBundleIconFile='corvix.icns', CorvixCommit=commit)
    for helper in list(fw.glob('Electron Helper*.app')):
        name = helper.stem.replace('Electron', 'Corvix')
        kind = name.replace('Corvix Helper', '').strip(' ()').lower()
        rename(helper / 'Contents', name, IDENTIFIER + '.helper' + ('.' + kind if kind else ''))
        (helper / 'Contents/Resources').mkdir(exist_ok=True)
        helper.rename(fw / (name + '.app'))
    icon(src / 'docs/assets/corvix-app-icon-macos.svg', temp, resources / 'corvix.icns')
    licenses = resources / 'ThirdPartyLicenses'
    licenses.mkdir()
    for name in ('react', 'react-dom', 'lucide-react', 'scheduler'):
        shutil.copyfile(src / 'node_modules' / name / 'LICENSE', licenses / (name + '.txt'))
    shutil.copyfile(vendor / 'LICENSE', licenses / 'electron.txt')
    shutil.copyfile(vendor / 'LICENSES.chromium.html', licenses / 'LICENSES.chromium.html')
    expected = payload(src, resources / 'app', commit)
    verify_payload(resources, expected)
    helpers = contents / 'Helpers'
    helpers.mkdir(exist_ok=True)
    run('/usr/bin/xcrun', 'swiftc', '-O', '-target', 'arm64-apple-macos13.0',
        src / 'scripts/macos/swap.swift', '-o', helpers / 'CorvixSwap')
    run('/usr/bin/xcrun', 'clang', '-Wall', '-Werror', '-O2', '-target', 'arm64-apple-macos13.0',
        src / 'scripts/macos/terminal.c', '-o', helpers / 'CorvixTerminal')
    signing.sign_app(bundle, identity)
    return bundle


def verify_volume(volume, commit):
    names = {'.DS_Store', '.background.tiff', '.corvix-dmg', 'Applications', 'Corvix.app'}
    check({f.name for f in volume.iterdir()} == names, '映像顶层文件不符')
    for name in names - {'Applications', 'Corvix.app'}:
        f = volume / name
        check(not f.is_symlink() and f.is_file(), '映像元数据不符')
    check(not (volume / 'Corvix.app').is_symlink(), '应用不能是快捷方式')
    check(os.readlink(volume / 'Applications') == '/Applications', '快捷方式目标错误')
    check((volume / '.corvix-dmg').read_text() == commit, '构建标记不符')


def verify_dmg(dmg, temp, expected, commit, team=None, assess=False, release=None):
    from ds_store import DSStore
    if team:
        signing.verify_signature(dmg, team, 'image', IDENTIFIER + '.dmg')
    run('/usr/bin/hdiutil', 'verify', dmg)
    volume = temp / 'mounted'
    volume.mkdir()
    run('/usr/bin/hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', volume, dmg)
    try:
        verify_volume(volume, commit)
        with DSStore.open(str(volume / '.DS_Store'), 'r') as layout:
            for name, point in POSITIONS.items():
                check(tuple(layout[name]['Iloc']) == point, '访达图标位置不符')
        installed = volume / 'Corvix.app'
        run('/usr/bin/codesign', '--verify', '--deep', '--strict', installed)
        info = plistlib.loads((installed / 'Contents/Info.plist').read_bytes())
        check(info['CFBundleIdentifier'] == IDENTIFIER and info['CorvixCommit'] == commit, '应用身份不符')
        if team:
            signing.verify_app(installed, team)
        if expected is None or release:
            # 公证前与装订后是独立进程，也要拒绝仅有 Electron 默认入口的候选。
            resources = installed / 'Contents/Resources'
            verify_payload(resources, manifest(resources / 'app'))
            package = json.loads((resources / 'app/package.json').read_bytes())
            check(package.get('buildCommit') == commit, '应用清单与构建标记不符')
        if release:
            check(info['CFBundleVersion'] == release['build'] and package['version'] == release['version']
                  and info['CFBundleShortVersionString'] == release['version'].split('-')[0], '目标版本与包内信息不一致')
        actual = manifest(installed)
        if expected is not None:
            check(actual == expected, '映像与签名前后核验的副本不一致')
        if assess:
            run('/usr/sbin/spctl', '--assess', '--type', 'execute', '--verbose=4', installed)
        return actual
    finally:
        run('/usr/sbin/diskutil', 'eject', volume)


def publish(candidate, final):
    # 校验文件先在候选包的临时目录刷盘，两个目标都独占创建，不覆盖已有文件。
    checksum = final.with_name(final.name + '.sha256')
    staged = candidate.parent / checksum.name
    value = digest(candidate)
    with staged.open('x') as f:
        f.write(value + '  ' + final.name + '\n')
        f.flush()
        os.fsync(f.fileno())
    os.link(staged, checksum)
    try:
        os.link(candidate, final)
    except OSError:
        checksum.unlink()
        raise
    return value


def main():
    import dmgbuild
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--electron-zip', required=True, type=Path)
    parser.add_argument('--build', help='默认从完整提交历史生成三段编号')
    parser.add_argument('--output', type=Path, default=PROJECT / 'release')
    parser.add_argument('--signing', choices=['local', 'developer-id'], default='local')
    parser.add_argument('--team', help='开发者团队 ID，仅用于 Developer ID 签名')
    parser.add_argument('--identity', help='同一团队有多个有效身份时指定证书指纹')
    args = parser.parse_args()
    if args.signing == 'developer-id':
        identity = signing.find_identity(args.team, args.identity)
    else:
        check(args.team is None and args.identity is None, '指定团队时必须显式使用 --signing developer-id')
        identity = None
    check(platform.system() == 'Darwin' and platform.machine() == 'arm64', '需要 Apple 芯片 Mac')
    check(not git('status', '--porcelain'), '请先提交全部改动')
    commit = git('rev-parse', 'HEAD')
    if args.build is None:
        args.build = build_number(commit)
    check(BUILD.fullmatch(args.build), '无效的三段构建号')
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output, prefix='.beta-') as name:
        temp = Path(name)
        src = temp / 'src'
        src.mkdir()
        # 从固定提交重新构建。忽略工作区中的 dist、个人设置与本地测试档。
        run('git', 'archive', '--output', temp / 'source.tar', commit)
        run('tar', '-xf', temp / 'source.tar', '-C', src)
        run('npm', 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', cwd=src)
        run('npm', 'run', 'build', cwd=src)
        bundle = build_app(temp, src, commit, args.build, args.electron_zip.resolve(), identity)
        expected = manifest(bundle)
        run('swift', src / 'scripts/macos/background.swift', args.signing, cwd=temp)
        marker = temp / '.corvix-dmg'
        marker.write_text(commit)
        flavor = 'signed' if identity else 'local'
        dmg = temp / f'Corvix-{args.build}-{commit[:7]}-arm64-{flavor}.dmg'
        final = output / dmg.name
        checksum = output / (dmg.name + '.sha256')
        check(not final.exists() and not checksum.exists(), '同名产物已存在，请另选目录或构建号')
        dmgbuild.build_dmg(str(dmg), 'Corvix ' + commit[:7], settings={
            'files': [str(bundle), str(marker)], 'symlinks': {'Applications': '/Applications'},
            # 隐藏扩展名会通过 SetFile 给已签名的应用写入 FinderInfo，导致严格验签失败。
            'format': 'UDZO', 'background': str(temp / 'install.png'),
            # 访达窗口尺寸包括标题栏，用户还可能打开底部状态栏。为内容留足 348 点。
            'window_rect': ((180, 140), (640, 412)), 'icon_locations': POSITIONS,
            'icon_size': 110, 'text_size': 14,
        })
        if identity:
            signing.sign_image(dmg, identity, IDENTIFIER + '.dmg')
        verify_dmg(dmg, temp, expected, commit, args.team)
        value = publish(dmg, final)
        print('Developer ID · 待公证' if identity else '本地临时签名 · 未公证', value, final.name)


if __name__ == '__main__':
    main()
