"""只使用合成产物，不要求本机有证书或挂载权限。"""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from dmg import manifest, payload, verify_payload, verify_volume, publish


class DmgChecks(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.src = base / 'src'
        self.resources = base / 'Resources'
        self.app = self.resources / 'app'
        (self.src / 'runtime').mkdir(parents=True)
        for file in ['main.cjs', 'scheduler.cjs', 'preload.cjs']:
            (self.src / 'runtime' / file).write_text('module.exports = {}')
        (self.src / 'package.json').write_text(json.dumps(dict(
            name='corvix-offline', version='0.1.4-rc.5', private=True, type='module',
            main='runtime/main.cjs', devDependencies={'example': '1'})))
        (self.src / 'dist/assets').mkdir(parents=True)
        (self.src / 'dist/index.html').write_text('<title>Corvix 鸦序</title><link href="./assets/a.css"><script src="./assets/a.js"></script>', encoding='utf-8')
        for f in ('a.css', 'a.js'):
            (self.src / 'dist/assets' / f).write_text('/* test */')
        (self.src / 'state.db').touch()
        (self.src / 'runtime/notes.txt').touch()
        self.expected = payload(self.src, self.app, 'a' * 40)

    def verify(self):
        verify_payload(self.resources, self.expected)

    def test_checksum_matches_the_delivered_extension(self):
        for suffix in ('.dmg', '.zip'):
            artifact = self.src / ('Corvix' + suffix)
            artifact.write_bytes(b'fixture')
            final = self.resources / artifact.name
            sha = publish(artifact, final)
            self.assertEqual((self.resources/(final.name+'.sha256')).read_text(), sha+'  '+final.name+'\n')

    def test_allowlist(self):
        self.verify()
        self.assertNotIn('devDependencies', json.loads((self.app / 'package.json').read_bytes()))
        self.assertNotIn('runtime/notes.txt', self.expected)
        self.assertNotIn('state.db', self.expected)

    def test_default_shell(self):
        (self.resources / 'default_app.asar').touch()
        self.assertRaises(ValueError, self.verify)

    def test_missing_entry(self):
        (self.app / 'runtime/main.cjs').unlink()
        self.assertRaises(ValueError, self.verify)

    def test_missing_asset_in_source(self):
        (self.app / 'dist/assets/a.js').unlink()
        self.expected = manifest(self.app)
        self.assertRaises(ValueError, self.verify)

    def test_unexpected_data(self):
        (self.app / 'state.db').touch()
        self.assertRaises(ValueError, self.verify)

    def test_changed_runtime(self):
        (self.app / 'runtime/scheduler.cjs').write_text('changed')
        self.assertRaises(ValueError, self.verify)

    def test_escaping_link(self):
        (self.app / 'external').symlink_to('../../src')
        self.assertRaises(ValueError, manifest, self.app)


    def test_manifest_through_directory_alias(self):
        (self.app / 'link').symlink_to('runtime/main.cjs')
        alias = self.resources / 'alias'
        alias.symlink_to('app')
        self.assertEqual(manifest(self.app), manifest(alias))

    def test_volume_commit_and_unexpected_files(self):
        volume = self.resources
        self.app.rename(volume / 'Corvix.app')
        (volume / 'Applications').symlink_to('/Applications')
        for name in ['.DS_Store', '.background.tiff', '.corvix-dmg']:
            (volume / name).write_text('a' * 40)
        verify_volume(volume, 'a' * 40)
        self.assertRaises(ValueError, verify_volume, volume, 'b' * 40)
        (volume / 'private.log').touch()
        self.assertRaises(ValueError, verify_volume, volume, 'a' * 40)


if __name__ == '__main__':
    unittest.main()
