"""手动批准后仅提交一次。等待、恢复、装订均沿用原提交，凭据由 notarytool 从钥匙串读取。"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from uuid import UUID

from dmg import check, digest, run, verify_dmg
from signing import validate_team


def notary(profile, action, target):
    cmd = ['xcrun', 'notarytool', action, str(target), '--keychain-profile', profile]
    if action != 'log':
        cmd.extend(['--output-format', 'json'])
    if action == 'submit':
        cmd.append('--no-wait')
    if action == 'wait':
        cmd.extend(['--timeout', '5m'])
    # 不把原始请求、钥匙串信息或失败响应写入发布包和日志。
    reply = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if reply.returncode:
        raise RuntimeError(f'Apple {action} 未正常返回，退出码 {reply.returncode}。请核实原提交，勿重新提交。')
    return json.loads(reply.stdout)


def store(path, data, *, exclusive=False):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', delete=False) as f:
        tmp = Path(f.name)
        json.dump(data, f, indent=2)
        f.flush()
        os.fsync(f.fileno())
    try:
        if exclusive:
            os.link(tmp, path)
        else:
            os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def submit_once(image, profile, record, request):
    # 网络断开时，服务端可能已经接收成功。先写入占位回执，避免超时或并发触发二次上传。
    store(record, {**request, 'status': 'unconfirmed'}, exclusive=True)
    reply = notary(profile, 'submit', image)
    job = str(UUID(reply['id']))
    store(record, {**request, 'id': job, 'status': 'submitted'})
    print('已提交，请保留回执并用 finish 继续：', job)


def validate_result(job, report, sha):
    check(str(UUID(report['jobId'])) == job, '公证报告编号不匹配')
    code = report.get('statusCode')
    check(report.get('status') == 'Accepted' and type(code) is int and code == 0, 'Apple 未接受此构建')
    value = report.get('sha256')
    check(isinstance(value, str) and value.lower() == sha, '公证报告中的 SHA-256 与候选包不一致')


def finish(image, profile, record, request, recover_id=None):
    # 回执会通过 rename 更新，锁候选包本身，避免并发收尾时仍持有旧回执的锁。
    with image.open('rb') as source:
        fcntl.flock(source, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finish_locked(image, profile, record, request, recover_id)


def finish_locked(image, profile, record, request, recover_id):
    data = json.loads(record.read_bytes())
    check(all(data.get(k) == v for k, v in request.items()), '回执与本次构建不符')
    final = image.with_name(image.name.removesuffix('-signed.dmg') + '-notarized.dmg')
    checksum = final.with_suffix('.dmg.sha256')
    # 已通过的回执不能被退回 Accepted。重复操作只核对已交付文件，不再联系 Apple。
    if 'stapledSHA256' in data:
        value = data['stapledSHA256']
        check(not recover_id and data.get('gatekeeper') == 'accepted' and data.get('status') == 'Accepted'
              and final.is_file() and not final.is_symlink() and digest(final) == value
              and checksum.is_file() and not checksum.is_symlink()
              and checksum.read_text() == value + '  ' + final.name + '\n', '已完成的产物或摘要不符，保留回执')
        print('已完成，最终摘要复核一致。', final.name)
        return
    check(not os.path.lexists(final) and not os.path.lexists(checksum), '目标文件已存在，请先核对，不覆盖')
    if recover_id:
        check('id' not in data and data['status'] == 'unconfirmed', '已有提交编号，不允许改绑')
        job = str(UUID(recover_id))
    else:
        check('id' in data, '提交是否送达未知。请核对 notarytool history 后指定 --recover-id，不要重发')
        job = str(UUID(data['id']))
    reply = notary(profile, 'info', job)
    check(str(UUID(reply['id'])) == job and reply['name'] == image.name, 'Apple 回执与候选文件不符')
    if reply['status'] == 'In Progress':
        reply = notary(profile, 'wait', job)
        check(str(UUID(reply['id'])) == job, '返回了其他提交的结果')
    status = reply['status']
    if status != 'Accepted':
        if not recover_id and status in ('Invalid', 'Rejected', 'In Progress'):
            store(record, {**data, 'status': status})
        raise RuntimeError('尚未通过 Apple 公证，请核对该编号的状态与日志。未装订或发布。')
    report = notary(profile, 'log', job)
    validate_result(job, report, request['sha256'])
    check(digest(image) == request['sha256'], '等待期间候选包发生了变化')
    data = {**request, 'id': job, 'status': 'Accepted', 'issueCount': len(report.get('issues') or [])}
    store(record, data)
    # 始终保留 Apple 实际收到的候选包。装订和策略检查都在独立副本上执行。
    with tempfile.TemporaryDirectory(dir=image.parent, prefix='.ticket-') as folder:
        temp = Path(folder)
        candidate = temp / final.name
        shutil.copyfile(image, candidate)
        check(digest(candidate) == request['sha256'], '装订前文件变动')
        run('xcrun', 'stapler', 'staple', candidate)
        run('xcrun', 'stapler', 'validate', candidate)
        run('spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature',
            '--verbose=4', candidate)
        verify_dmg(candidate, temp, None, request['commit'], request['team'], assess=True)
        value = digest(candidate)
        line = value + '  ' + final.name + '\n'
        # 在临时目录完成写入和刷盘，再独占发布，写入中断不会留下半份校验文件。
        staged_checksum = temp / checksum.name
        with staged_checksum.open('x') as f:
            f.write(line)
            f.flush()
            os.fsync(f.fileno())
        os.link(staged_checksum, checksum)
        try:
            os.link(candidate, final)
        except OSError:
            checksum.unlink()
            raise
        store(record, {**data, 'stapledSHA256': value, 'gatekeeper': 'accepted'})
        print('装订与系统评估通过，文件仅保存在本机。', line, end='')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['submit', 'finish'])
    parser.add_argument('image', type=Path)
    parser.add_argument('--profile', required=True, help='notarytool 的钥匙串配置名称')
    parser.add_argument('--team', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--sha256', required=True, help='已核对的签名候选包摘要')
    parser.add_argument('--recover-id', help='仅在首次请求回执丢失且已从 Apple 核实原提交后使用')
    args = parser.parse_args()
    validate_team(args.team)
    check(re.fullmatch('[0-9a-f]{40}', args.commit), '必须提供完整提交号')
    check(re.fullmatch('[0-9a-f]{64}', args.sha256), '必须提供候选文件 SHA-256')
    check(args.image.is_file() and not args.image.is_symlink(), '只接受本地候选文件')
    image = args.image.resolve()
    check(image.name.endswith(f'-{args.commit[:7]}-arm64-signed.dmg'), '仅可提交该版本的 Developer ID 候选包')
    check(digest(image) == args.sha256, '候选包与批准的摘要不一致')
    request = dict(sha256=args.sha256, team=args.team, commit=args.commit)
    record = image.parent / ('.notary-' + args.sha256 + '.json')
    if args.action == 'finish':
        finish(image, args.profile, record, request, args.recover_id)
        return
    check(not args.recover_id and not record.exists(), '已有提交记录请使用 finish，不要重新上传')
    with tempfile.TemporaryDirectory(dir=image.parent) as folder:
        temp = Path(folder)
        candidate = temp / image.name
        shutil.copyfile(image, candidate)
        verify_dmg(candidate, temp, None, args.commit, args.team)
        check(digest(candidate) == args.sha256, '签名校验期间候选文件发生了变化')
        submit_once(candidate, args.profile, record, request)


if __name__ == '__main__':
    main()
