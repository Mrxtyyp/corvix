import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import dmg
import github_release as gh


class VersionTests(unittest.TestCase):
    def test_build(self):
        with patch.object(dmg, 'git', side_effect=['false','599','false','600','false','10000','true']):
            self.assertEqual(dmg.build_number('a'), '200.5.99')
            self.assertEqual(dmg.build_number('b'), '200.6.0')
            self.assertEqual(dmg.build_number('c'), '201.0.0')
            self.assertRaises(ValueError, dmg.build_number, 'd')

    def test_versions(self):
        for v in ['0.2.0-beta.1','0.1.4-rc.5','1.1.0']:
            self.assertTrue(dmg.VERSION.fullmatch(v))
        for v in ['1.0','1.0.1-beta','01.1.1','0.1.4-rc.0','0.0.2-beta.01']:
            self.assertFalse(dmg.VERSION.fullmatch(v))

    def test_preview_only_and_invalid_package(self):
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp)/'Corvix-200.5.1-aaaaaaa-arm64-notarized.dmg'
            image.write_bytes(b'test')
            meta = gh.metadata(image, 'a'*40, '0.2.0-beta.1',['改进'],['Change'])
            self.assertEqual(meta['channel'], 'beta')
            self.assertRaises(ValueError,gh.metadata, image,'b'*40,'0.2.0',[],[])
            checksum = image.with_suffix('.dmg.sha256')
            checksum.write_text(meta['sha256'] + '  ' + image.name + '\n')
            with patch.object(gh,'run') as run, patch.object(gh,'git') as git, patch('builtins.print'):
                gh.release(image, meta)
                self.assertRaises(ValueError, gh.release, image, meta, 'wrong-tag')
                git.return_value = ''
                tag = 'v0.2.0-beta.1-build.200.5.1'
                with patch.object(gh.subprocess,'check_output',return_value=tag+'\n'):
                    self.assertRaises(ValueError, gh.release, image, meta, tag)
                run.assert_not_called()
                git.assert_called_once()
                git.reset_mock()
                checksum.write_text('bad')
                self.assertRaises(ValueError, gh.release, image, meta)
                run.assert_not_called()
                git.assert_not_called()

    def test_wrong_release_or_upload_stops(self):
        meta=dict(commit='a'*40,channel='beta')
        assets={'a':(2,'1'),'b':(3,'2')}
        remote=dict(tag_name='v1',target_commitish=meta['commit'],draft=True,prerelease=True,
                    assets=[dict(state='uploaded',size=n,digest='sha256:'+d,name=k) for k,(n,d) in assets.items()])
        gh.verify_remote(remote,meta,'v1',assets,True)
        for diff in [dict(draft=False), dict(prerelease=False), dict(target_commitish='main'),dict(assets=[])]:
            self.assertRaises(ValueError, gh.verify_remote,{**remote,**diff},meta,'v1',assets,True)
        remote['assets'][0]['digest']='bad'
        self.assertRaises(ValueError, gh.verify_remote, remote,meta,'v1',assets,True)
