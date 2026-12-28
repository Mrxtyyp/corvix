"""签名和公证的离线回归。所有授权、网络和系统策略调用都使用替身。"""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

import notarize
import signing

TEAM = 'TESTTEAM01'
FINGERPRINT = '1' * 40
IDENTITY = signing.Identity(TEAM, FINGERPRINT)
LISTING = f'  1) {FINGERPRINT} "Developer ID Application: Test Company ({TEAM})"\n'


class SigningTests(unittest.TestCase):
    def test_only_developer_id_application(self):
        self.assertEqual(signing.select_identity(TEAM, LISTING), IDENTITY)
        for kind in ('Apple Development', 'Apple Distribution', 'Developer ID Installer'):
            with self.assertRaises(ValueError):
                signing.select_identity(TEAM, LISTING.replace('Developer ID Application', kind))

    def test_refuse_missing_ambiguous_wrong_team_or_wrong_certificate(self):
        other = LISTING.replace(FINGERPRINT, '2' * 40)
        for listing in ('', LISTING + other, LISTING.replace(TEAM, 'TESTTEAM02')):
            self.assertRaises(ValueError, signing.select_identity, TEAM, listing)
        self.assertRaises(ValueError, signing.select_identity, '', LISTING)
        self.assertRaises(ValueError, signing.select_identity, TEAM, LISTING, '0' * 40)
        self.assertEqual(signing.select_identity(TEAM, LISTING + other, FINGERPRINT), IDENTITY)

    def test_timestamp_hardened_runtime_and_least_privilege(self):
        for kind in ('library', 'tool', 'v8'):
            args = signing.sign_args(IDENTITY, kind, 'jit.plist')
            self.assertIn('--timestamp', args)
            self.assertNotIn('--timestamp=none', args)
            self.assertNotIn('--deep', args)
            self.assertEqual('--entitlements' in args, kind == 'v8')
            self.assertEqual('runtime' in args, kind != 'library')
        self.assertEqual(signing.JIT, {'com.apple.security.cs.allow-jit': True})
        self.assertEqual(signing.sign_args(None, 'v8', 'ignored'), ['--sign', '-', '--timestamp=none'])

    def test_refuse_unsigned_or_missing_runtime(self):
        detail = 'Identifier=com.example.mac\nTeamIdentifier=' + TEAM + '\nTimestamp=today\nflags=0x10000(runtime)\n'
        signing.check_details(detail, TEAM, 'tool', 'com.example.mac')
        for bad in (detail.replace('Timestamp','Signed Time'), detail.replace(TEAM, 'other'),
                    detail.replace('runtime', 'adhoc'), detail.replace('mac', 'other')):
            self.assertRaises(ValueError, signing.check_details, bad, TEAM, 'tool', 'com.example.mac')

    def test_bad_profile_and_timeout_never_retry(self):
        import subprocess
        with patch('notarize.subprocess.run', side_effect=subprocess.TimeoutExpired('submit', 5)) as tool:
            for profile in ('', ' ', '--force'):
                self.assertRaises(ValueError, notarize.notary, profile, 'submit', 'test.dmg')
            tool.assert_not_called()
            self.assertRaises(RuntimeError, notarize.notary, 'profile', 'submit', 'test.dmg')
            self.assertEqual(tool.call_count, 1)
            self.assertEqual(tool.call_args.args[0][0], '/usr/bin/xcrun')
            self.assertGreater(tool.call_args.kwargs['timeout'], 0)

    def test_nested_code_first(self):
        with TemporaryDirectory() as name:
            bundle = Path(name) / 'Corvix.app'
            fw = bundle / 'Contents/Frameworks'
            version = fw / 'Electron Framework.framework/Versions/A'
            (version / 'Helpers').mkdir(parents=True)
            (version / 'Helpers/crashpad').touch()
            (fw / 'Corvix Helper (Renderer).app').mkdir()
            targets = list(signing.targets(bundle))
            self.assertEqual(targets[0], (version / 'Helpers/crashpad', 'tool'))
            self.assertEqual(targets[-1], (bundle, 'v8'))
            self.assertEqual(targets[-2][1], 'v8')


class NotaryTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        self.image = folder / 'Corvix-104.5.11-aaaaaaa-arm64-signed.dmg'
        self.image.write_bytes(b'candidate')
        self.receipt = folder / 'receipt.json'
        self.request = dict(sha256=notarize.digest(self.image), team=TEAM, commit='a' * 40)
        self.job = str(uuid4())
        # 模拟回执不在终端输出，避免被误认为 Apple 的真实提交。
        quiet = patch('builtins.print')
        self.addCleanup(quiet.stop)
        quiet.start()
        self.call = self.enter('notary')
        self.run = self.enter('run')
        self.verify = self.enter('verify_dmg')
        self.info = dict(id=self.job, name=self.image.name, status='Accepted')
        self.report = dict(jobId=self.job.upper(), status='Accepted', statusCode=0,
                           sha256=self.request['sha256'], issues=None)

    def enter(self, name):
        task = patch.object(notarize, name)
        self.addCleanup(task.stop)
        return task.start()

    def submit(self):
        return notarize.submit_once(self.image, 'profile', self.receipt, self.request)

    def finish(self, recovered=None):
        return notarize.finish(self.image, 'profile', self.receipt, self.request, recovered)

    def sent(self):
        self.call.return_value = {'id': self.job}
        self.submit()
        self.call.reset_mock()

    def test_one_submit_even_on_disconnect(self):
        self.call.side_effect = RuntimeError('断开')
        self.assertRaises(RuntimeError, self.submit)
        self.assertRaises(FileExistsError, self.submit)
        self.assertRaises(ValueError, self.finish)
        self.assertEqual(self.call.call_count, 1)

    def test_recovery_never_submits_again(self):
        notarize.store(self.receipt, {**self.request, 'status': 'unconfirmed'})
        self.call.side_effect = [self.info, self.report]
        self.finish(self.job)
        self.assertEqual([c.args[1] for c in self.call.call_args_list], ['info', 'log'])
        self.assertEqual(json.loads(self.receipt.read_text())['id'], self.job)

    def test_wait_then_validate_and_staple_a_copy(self):
        self.sent()
        def staple(*cmd):
            if 'staple' in cmd:
                cmd[-1].write_bytes(b'with-ticket')
        self.run.side_effect = staple
        self.call.side_effect = [{**self.info, 'status': 'In Progress'}, self.info, self.report]
        self.finish()
        self.assertEqual([c.args[1] for c in self.call.call_args_list], ['info', 'wait', 'log'])
        self.assertEqual(self.image.read_bytes(), b'candidate')
        final = next(self.image.parent.glob('*-notarized.dmg'))
        self.assertEqual(final.read_bytes(), b'with-ticket')
        self.assertEqual(final.with_suffix('.dmg.sha256').read_text().split()[0], notarize.digest(final))
        self.assertTrue(self.verify.call_args.kwargs['assess'])

    def test_repeat_finish_preserves_receipt_and_never_contacts_apple(self):
        self.sent()
        self.call.side_effect = [self.info, self.report]
        self.finish()
        before = self.receipt.read_bytes()
        self.call.reset_mock()
        self.run.reset_mock()
        self.finish()
        final = next(self.image.parent.glob('*-notarized.dmg'))
        final.write_bytes(b'changed')
        self.assertRaises(ValueError, self.finish)
        self.assertEqual(self.receipt.read_bytes(), before)
        self.call.assert_not_called()
        self.run.assert_not_called()

    def test_busy_finish_does_not_change_state(self):
        import fcntl
        self.sent()
        before = self.receipt.read_bytes()
        with self.image.open('rb') as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            self.assertRaises(BlockingIOError, self.finish)
        self.assertEqual(before, self.receipt.read_bytes())
        self.call.assert_not_called()

    def test_wait_timeout_resumes_original_job(self):
        self.sent()
        self.call.side_effect = [{**self.info, 'status': 'In Progress'}, RuntimeError('timeout')]
        self.assertRaises(RuntimeError, self.finish)
        self.assertEqual(json.loads(self.receipt.read_text())['id'], self.job)
        self.run.assert_not_called()

    def test_invalid_or_unknown_cannot_publish(self):
        self.sent()
        for status in ('Invalid', 'Rejected', 'Unknown'):
            self.call.return_value = {**self.info, 'status': status}
            self.assertRaises(RuntimeError, self.finish)
        self.run.assert_not_called()

    def test_report_must_match_id_digest_and_status(self):
        self.sent()
        for delta in ({'jobId': str(uuid4())}, {'sha256': '0' * 64}, {'statusCode': 1},
                      {'statusCode': False}, {'sha256': None}):
            self.call.side_effect = [self.info, {**self.report, **delta}]
            self.assertRaises(ValueError, self.finish)
        self.run.assert_not_called()

    def test_checksum_disk_full_leaves_no_partial_output(self):
        self.sent()
        self.call.side_effect = [self.info, self.report]
        with patch('notarize.os.fsync', side_effect=[None, OSError('模拟磁盘写满')]):
            self.assertRaises(OSError, self.finish)
        self.assertEqual(json.loads(self.receipt.read_text())['status'], 'Accepted')
        self.assertFalse(list(self.image.parent.glob('*-notarized.dmg*')))

    def test_local_tamper_and_failed_assessment_keep_output_empty(self):
        self.sent()
        self.image.write_bytes(b'changed')
        self.call.side_effect = [self.info, self.report]
        self.assertRaises(ValueError, self.finish)
        self.run.assert_not_called()
        self.image.write_bytes(b'candidate')
        self.call.side_effect = [self.info, self.report]
        self.verify.side_effect = ValueError('Gatekeeper blocked')
        self.assertRaises(ValueError, self.finish)
        self.assertFalse(list(self.image.parent.glob('*-notarized.dmg*')))


if __name__ == '__main__':
    unittest.main()
