"""Developer ID 只走登录钥匙串。签名身份不明确时停止，不降级成临时签名。"""
from dataclasses import dataclass
import os
import plistlib
import re
import subprocess

JIT = {'com.apple.security.cs.allow-jit': True}
CODESIGN = '/usr/bin/codesign'


@dataclass(frozen=True)
class Identity:
    team: str
    fingerprint: str


def validate_team(team):
    if not re.fullmatch('[A-Z0-9]{10}', team or ''):
        raise ValueError('请显式指定签名团队的 10 位 Team ID')


def select_identity(team, listing, fingerprint=None):
    validate_team(team)
    matches = set(re.findall(
        r'^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"Developer ID Application: [^"\n]+ \('
        + team + r'\)"\s*$', listing, re.MULTILINE))
    matches = {item.upper() for item in matches}
    if fingerprint is not None:
        matches &= {fingerprint.upper()}
    if len(matches) != 1:
        raise ValueError('需要该团队唯一有效的 Developer ID Application 身份和私钥。多张可用时请补充 --identity')
    return Identity(team, matches.pop())


def find_identity(team, fingerprint):
    validate_team(team)
    listing = subprocess.check_output(
        ['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
    return select_identity(team, listing, fingerprint)


def targets(bundle):
    # 从最内层开始。只有运行 V8 的应用进程需要 JIT，框架和辅助命令不继承这个权限。
    for name in ('CorvixSwap', 'CorvixTerminal'):
        tool = bundle / 'Contents/Helpers' / name
        if tool.is_file():
            yield tool, 'tool'
    fw = bundle / 'Contents/Frameworks'
    electron = fw / 'Electron Framework.framework/Versions/A'
    for item in sorted((electron / 'Libraries').glob('*.dylib')):
        yield item, 'library'
    for item in sorted((electron / 'Helpers').iterdir()):
        yield item, 'tool'
    yield fw / 'Squirrel.framework/Versions/A/Resources/ShipIt', 'tool'
    for item in sorted(fw.glob('*.framework')):
        yield item, 'library'
    for item in sorted(fw.glob('*.app')):
        yield item, 'tool' if item.name.endswith(' (Plugin).app') else 'v8'
    yield bundle, 'v8'


def sign_args(identity, kind, entitlements):
    if identity is None:
        return ['--sign', '-', '--timestamp=none']
    args = ['--sign', identity.fingerprint, '--timestamp']
    if kind in ('v8', 'tool'):
        args += ['--options', 'runtime']
    if kind == 'v8':
        args += ['--entitlements', entitlements]
    return args


def sign_app(bundle, identity):
    entitlements = bundle.parent / 'runtime.plist'
    if identity:
        entitlements.write_bytes(plistlib.dumps(JIT))
    for item, kind in targets(bundle):
        subprocess.run([CODESIGN, '--force', *sign_args(identity, kind, entitlements), item], check=True)
    subprocess.run([CODESIGN, '--verify', '--deep', '--strict', bundle], check=True)
    if identity:
        verify_app(bundle, identity.team)


def sign_image(image, identity, identifier):
    subprocess.run([CODESIGN, '--sign', identity.fingerprint, '--timestamp',
                    '--identifier', identifier, image], check=True)
    verify_signature(image, identity.team, 'image', identifier)


def check_details(details, team, kind, identifier=None):
    fields = dict(row.split('=', 1) for row in details.splitlines() if '=' in row)
    if fields.get('TeamIdentifier') != team or (identifier and fields.get('Identifier') != identifier):
        raise ValueError('签名团队或标识与目标不符')
    if not fields.get('Timestamp') or fields['Timestamp'].lower() == 'none':
        raise ValueError('缺少 Apple 安全时间戳')
    if kind in ('v8', 'tool') and not re.search(r'flags=\S+\([^)]*\bruntime\b', details):
        raise ValueError('可执行文件未开启 Hardened Runtime')


def verify_signature(path, team, kind, identifier=None):
    validate_team(team)
    # Apple TN3127 的 Developer ID Application 证书类型，加上本次选择的团队。
    requirement = ('anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists '
                   'and certificate leaf[field.1.2.840.113635.100.6.1.13] exists '
                   f'and certificate leaf[subject.OU] = "{team}"')
    subprocess.run([CODESIGN, '--verify', '--strict', '--all-architectures', '-R=' + requirement, path],
                   check=True)
    details = subprocess.check_output([CODESIGN, '--display', '--verbose=4', path],
                                      stderr=subprocess.STDOUT, text=True, env={**os.environ, 'LC_ALL': 'C'})
    check_details(details, team, kind, identifier)
    if kind != 'image':
        xml = subprocess.check_output([CODESIGN, '--display', '--entitlements', '-', '--xml', path],
                                      stderr=subprocess.DEVNULL)
        actual = plistlib.loads(xml) if xml.strip() else {}
        if actual != (JIT if kind == 'v8' else {}):
            raise ValueError('签名权限超出预期或缺少必要权限：' + path.name)


def verify_app(bundle, team):
    for item, kind in targets(bundle):
        verify_signature(item, team, kind)
