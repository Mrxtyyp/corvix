"""仅准备或明确批准后发布已公证 DMG。与后台开放下载是两次独立操作。"""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from dmg import BUILD, VERSION, check, digest, git, run, verify_dmg
from signing import validate_team

REPO = 'iquhe/corvix'


def metadata(image, commit, version, notes, english):
    check(VERSION.fullmatch(version) and len(commit) == 40, '版本或提交号无效')
    build = image.name.split('-')[1] if image.name.startswith('Corvix-') else ''
    check(BUILD.fullmatch(build) and image.name == f'Corvix-{build}-{commit[:7]}-arm64-notarized.dmg',
          '只允许本次构建装订完成的 DMG')
    for lines in [notes, english]:
        check(isinstance(lines, list) and 1 <= len(lines) <= 10 and all(
            isinstance(x, str) and x.strip() and len(x) <= 200 and not any(c in x for c in '\r\n\0')
            for x in lines), '需要每种语言 1 至 10 条简短更新说明')
    return dict(action='publish', channel='beta' if '-' in version else 'stable', version=version,
                build=build, commit=commit, sha256=digest(image), releaseNotes=notes, releaseNotesEn=english)


def verify_remote(data, meta, tag, assets, draft):
    check(data['target_commitish'] == meta['commit'] and data['tag_name'] == tag and
          data['draft'] is draft and data['prerelease'] is (meta['channel'] == 'beta'), '远端版本不一致')
    check(len(data['assets']) == 2 and {x['name'] for x in data['assets']} == set(assets), '远端资产不一致')
    for asset in data['assets']:
        length, sha = assets[asset['name']]
        check(asset['state'] == 'uploaded' and asset['size'] == length and
              asset['digest'] == 'sha256:' + sha, '远端文件校验失败')


def release(image, meta, approved=None):
    tag = 'v' + meta['version'] + '-build.' + meta['build']
    checksum = image.with_suffix('.dmg.sha256')
    check(not checksum.is_symlink() and checksum.read_text() == meta['sha256'] + '  ' + image.name + '\n',
          '校验文件与 DMG 不匹配')
    assets = {f.name: (f.stat().st_size, digest(f)) for f in (image, checksum)}
    notes = '\n'.join('- ' + x for x in meta['releaseNotes'] + meta['releaseNotesEn'])
    text = f"{notes}\n\nApple silicon · {meta['build']}\n\nSHA-256\n\n`{meta['sha256']}`"
    print(tag, text, json.dumps(meta, ensure_ascii=False, indent=2), sep='\n')
    if approved is None:
        return
    check(approved == tag, '需明确指定已批准的完整标签')
    # 不对已经存在的标签或草稿执行编辑。任一步骤失败后人工核对 GitHub，不自动重发。
    check(not git('ls-remote', '--tags',
                  'https://github.com/' + REPO + '.git', 'refs/tags/' + tag), '标签已存在')
    # 草稿未必有对应的 Git 标签，按有写权限的发布者视角检查所有分页。
    drafts = subprocess.check_output(['gh', 'api', '--paginate', f'repos/{REPO}/releases?per_page=100',
                                     '--jq', '.[].tag_name'], text=True)
    check(tag not in drafts.splitlines(), '已存在同名草稿或版本，请先人工核对')
    def query():
        return json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/releases/{rid}']))
    pre = meta['channel'] == 'beta'
    args = ['gh', 'release', 'create', tag, str(image), str(checksum), '--repo', REPO, '--draft',
            '--target', meta['commit'], '--title', 'Corvix ' + meta['version'] + (' · 内测' if pre else ''),
            '--notes', text]
    if pre:
        args += ['--prerelease', '--latest=false']
    run(*args)
    rid = int(subprocess.check_output(['gh', 'release', 'view', tag, '--repo', REPO, '--json', 'databaseId',
                                       '--jq', '.databaseId'], text=True).strip())
    draft = query()
    verify_remote(draft, meta, tag, assets, True)
    check(draft['body'].replace('\r\n', '\n').strip() == text.strip(), '草稿说明不符')
    result = json.loads(subprocess.check_output(['gh', 'api', '--method', 'PATCH',
                       f'repos/{REPO}/releases/{rid}', '--input', '-'], input=json.dumps(
                       dict(draft=False, prerelease=pre, make_latest='false' if pre else 'true')).encode()))
    verify_remote(result, meta, tag, assets, False)
    print(result['html_url'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image', type=Path)
    parser.add_argument('--team', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--notes', type=Path, required=True, help='包含 releaseNotes 和 releaseNotesEn 的 JSON')
    parser.add_argument('--publish', metavar='APPROVED_TAG', help='省略时只预览')
    args = parser.parse_args()
    validate_team(args.team)
    check(args.image.is_file() and not args.image.is_symlink(), '需指定公证包原文件')
    image = args.image.resolve()
    commit = git('rev-parse', '--verify', '--end-of-options', args.commit + '^{commit}')
    check(commit == args.commit, '请指定完整 Git 提交号')
    version = json.loads(git('show', commit + ':package.json'))['version']
    notes = json.loads(args.notes.read_bytes())
    meta = metadata(image, commit, version, notes['releaseNotes'], notes['releaseNotesEn'])
    with tempfile.TemporaryDirectory() as folder:
        run('/usr/bin/xcrun', 'stapler', 'validate', image)
        run('/usr/sbin/spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', image)
        verify_dmg(image, Path(folder).resolve(), None, commit, args.team, assess=True, release=meta)
    check(digest(image) == meta['sha256'], '检查期间安装包已变化')
    release(image, meta, args.publish)


if __name__ == '__main__':
    main()
