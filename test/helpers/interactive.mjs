import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'

export function fixture(dir,node=process.execPath) {
  const script=path.resolve(import.meta.dirname,'../fixtures/interactive.mjs')
  if(process.platform==='win32'){
    const src=path.join(dir,'ConsoleSample.cs'), exe=path.join(dir,'Codex Example.exe')
    fs.writeFileSync(src,'\ufeffusing System.Diagnostics; class Demo { static int Main(string[] args) { var p=new ProcessStartInfo('+
      JSON.stringify(node)+','+JSON.stringify('"'+script+'" ')+'+string.Join(" ",args));p.UseShellExecute=false;'+
      'var child=Process.Start(p);child.WaitForExit();return child.ExitCode;} }')
    const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
    const result=spawnSync(compiler,['/nologo','/target:exe','/out:'+exe,src],{encoding:'utf8'})
    if(result.status!==0)throw Error(result.stdout)
    return exe
  }
  const file=path.join(dir,'Codex Example')
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
  fs.writeFileSync(file,'#!/bin/sh\nexec '+quote(node)+' '+quote(script)+' "$@"\n',{mode:0o700})
  return file
}
