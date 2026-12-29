"""将已核验的运行目录编入当前用户的 MSI。没有下载、签名和发布操作。"""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'macos'))
from dmg import BUILD, VERSION, check, manifest, publish

HERE = Path(__file__).resolve().parent
WIX = 'http://schemas.microsoft.com/wix/2006/wi'
ET.register_namespace('', WIX)
ET.register_namespace('util', 'http://schemas.microsoft.com/wix/UtilExtension')


def add(parent, tag, **attrs):
    return ET.SubElement(parent, '{' + WIX + '}' + tag, attrs)


def key(name):
    return hashlib.sha256(name.casefold().encode()).hexdigest()[:28]


def author(dist, build, commit, version):
    check(BUILD.fullmatch(build) and int(build.split('.')[0]) <= 255, 'MSI 构建号超出范围')
    check(VERSION.fullmatch(version) and re.fullmatch('[0-9a-f]{40}', commit), '版本或提交号无效')
    tree = ET.parse(HERE/'installer.wxs').getroot()
    product = tree.find('{*}Product')
    feature = product.find('{*}Feature')
    add(product, 'Icon', Id='Corvix.exe', SourceFile=str(HERE/'Corvix.ico'))
    add(product, 'Property', Id='ARPPRODUCTICON', Value='Corvix.exe')
    family = uuid.UUID(product.attrib['UpgradeCode'])
    product.set('Version', build)
    product.set('Id', str(uuid.uuid5(family, build + '/' + commit)).upper())
    # 只替换本产品的较老构建。相同编号不同提交会被明确拒绝。
    upgrade = add(product, 'Upgrade', Id=str(family).upper())
    add(upgrade, 'UpgradeVersion', Maximum=build, IncludeMaximum='no', Property='CXOLDER')
    add(upgrade, 'UpgradeVersion', Minimum=build, IncludeMinimum='yes', OnlyDetect='yes', Property='CXNEWER')

    paths = manifest(dist)
    required = {'Corvix.exe', 'resources/app/package.json', 'resources/app/runtime/main.cjs',
                'resources/app/runtime/CorvixHost.exe'}
    check(required.issubset(paths), '安装包入口缺失')
    check(len(paths) == len({name.casefold() for name in paths}), '安装文件重名')
    dirs = {'.': tree.find(".//{*}Directory[@Id='AppFolder']")}

    def folder(rel):
        if rel not in dirs:
            parent = folder(Path(rel).parent.as_posix())
            dirs[rel] = add(parent, 'Directory', Id='D'+key(rel), Name=Path(rel).name)
        return dirs[rel]

    for name in sorted(paths):
        p = Path(name)
        check(not paths[name].startswith('link:') and not any(
            ':' in part or part.startswith('.') or part.endswith((' ', '.')) or
            re.fullmatch(r'(?i:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?', part)
            for part in p.parts), '安装目录不允许链接或特殊路径')
        check(p.suffix.lower() not in {'.db','.sqlite','.key','.pfx'} and
              (len(p.parts) == 1 or name.startswith(('locales/','resources/app/runtime/',
                  'resources/app/dist/')) or name == 'resources/app/package.json'), '发现运行目录外文件')
        directory = folder(p.parent.as_posix())
        token = key(name)
        component = add(directory,'Component',Id='C'+token,Win64='yes',
                        Guid=str(uuid.uuid5(family, 'file/' + name.casefold())).upper())
        add(component,'RegistryValue',Root='HKCU',Key=r'Software\Corvix\Installer\Files',
            Name=token,Type='integer',Value='1',KeyPath='yes')
        fid = 'DesktopExe' if name == 'Corvix.exe' else 'F'+token
        add(component,'File',Id=fid,Source=str(dist/p),Name=p.name)
        if name == 'Corvix.exe':
            for dest in ['DesktopFolder','ProgramMenuFolder']:
                add(component, 'Shortcut', Id='Link'+dest, Name='Corvix', Directory=dest,
                    WorkingDirectory='AppFolder', Target='[#DesktopExe]', Icon='Corvix.exe', Advertise='no')
            shell = component
        add(feature,'ComponentRef',Id='C'+token)
    # MSI 只回收已登记的文件和空目录，不使用目录通配符，也不递归删除。
    for name, directory in dirs.items():
        add(shell,'RemoveFolder',Id='R'+key(name),Directory=directory.attrib['Id'],On='uninstall')
    return tree


def build_msi(dist, build, commit, version, output):
    target = output/f'Corvix-{build}-{commit[:7]}-win32-x64-setup.msi'
    check(not target.exists() and not target.with_suffix('.msi.sha256').exists(), '同名 MSI 或摘要已存在')
    meta = json.loads((dist/'resources/app/package.json').read_bytes())
    check(meta['buildCommit'] == commit and meta['version'] == version and
          meta['windowsBuild'] == build, '安装源和构建版本不符')
    return compile_msi(author(dist, build, commit, version), target)


def compile_msi(document, target):
    tools = Path(os.environ.get('WIX',r'C:\Program Files (x86)\WiX Toolset v3.14'))/'bin'
    check(tools.is_absolute() and all((tools/x).is_file() for x in ('candle.exe','light.exe')),
          '请安装 WiX Toolset 3.14.1 并设置 WIX 指向安装根目录')
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        tmp = Path(temp)
        ET.ElementTree(document).write(tmp/'app.wxs',encoding='utf-8',xml_declaration=True)
        common = ['-nologo','-ext','WixUtilExtension']
        subprocess.run([tools/'candle.exe',*common,'app.wxs'],cwd=tmp,check=True)
        subprocess.run([tools/'light.exe',*common,'-ext','WixUIExtension','-cultures:zh-cn',
                        '-out',target.name,'app.wixobj'],cwd=tmp,check=True)
        value = publish(tmp/target.name,target)
        print(target.name,value)
    return target
