"""不需要 WiX 和凭据的安装器结构回归。"""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET

import installer


class InstallerTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dist = Path(temp.name) / 'Corvix'
        for name in ['Corvix.exe', 'resources/app/runtime/CorvixHost.exe',
                     'resources/app/runtime/main.cjs', 'resources/app/package.json', 'locales/zh-CN.pak']:
            f = self.dist / name
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b'offline')

    def tree(self, version='200.5.19', commit='a'*40):
        doc = installer.author(self.dist, version, commit, '0.2.0-beta.1')
        return ET.fromstring(ET.tostring(doc))

    def test_baseline_module_loads(self):
        import previous
        self.assertTrue((previous.PROJECT/'runtime/main.cjs').is_file())
        self.assertEqual(len(previous.BASE),40)

    def test_scope_and_shortcuts(self):
        tree = self.tree()
        self.assertEqual(tree.find('.//{*}Package').get('InstallScope'), 'perUser')
        self.assertEqual(tree.find('.//{*}Package').get('Platform'), 'x64')
        self.assertEqual(tree.find(".//{*}SetDirectory[@Id='AppFolder']").get('Value'), r'[LocalAppDataFolder]Programs\Corvix')
        self.assertFalse(tree.findall(".//{*}RemoveFolder[@Directory='UserPrograms']"))
        self.assertEqual({e.get('Directory') for e in tree.findall('.//{*}Shortcut')}, {'DesktopFolder','ProgramMenuFolder'})
        self.assertTrue(all(e.get('Root')=='HKCU' for e in tree.findall('.//{*}RegistryValue')))
        self.assertFalse(tree.findall('.//{*}RemoveFile'))
        self.assertEqual(len(tree.findall('.//{*}File')),5)
        self.assertTrue(tree.findall('.//{*}Dialog'))

    def test_upgrade_and_rollback(self):
        old, new = self.tree(), self.tree('200.5.20','b'*40)
        product = lambda t: t.find('.//{*}Product')
        self.assertEqual(product(old).get('UpgradeCode'),product(new).get('UpgradeCode'))
        self.assertNotEqual(product(old).get('Id'),product(new).get('Id'))
        self.assertEqual(product(old).get('Id'),product(self.tree()).get('Id'))
        self.assertEqual(old.find('.//{*}RemoveExistingProducts').get('After'),'InstallInitialize')
        self.assertTrue(any(e.get('OnlyDetect')=='yes' and e.get('IncludeMinimum')=='yes'
                            for e in old.findall('.//{*}UpgradeVersion')))
        self.assertTrue(all(e.get('CloseMessage')=='no' and not e.get('TerminateProcess')
                            for e in old.findall('.//{*}CloseApplication')))
        self.assertTrue(old.findall('.//{*}CloseApplication'))

    def test_invalid_metadata_and_missing_executable(self):
        for version in ['256.0.0', '0.1', '200.0.000', '1.999.0','200.0.0.1']:
            with self.assertRaises(ValueError): self.tree(version)
        with self.assertRaises(ValueError): self.tree(commit='HEAD')
        (self.dist/'Corvix.exe').unlink()
        with self.assertRaises(ValueError): self.tree()

    def test_refuse_unmanaged_data_or_duplicate_paths(self):
        for name in ['state.db', 'CorvixData/record.txt', 'resources/app/unknown.txt', 'CON.txt']:
            extra = self.dist/name
            extra.parent.mkdir(exist_ok=True)
            extra.write_bytes(b'example')
            with self.assertRaises(ValueError): self.tree()
            extra.unlink()


if __name__ == '__main__':
    unittest.main()
