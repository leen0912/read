param(
  [switch]$SessionOnly
)

$ErrorActionPreference = 'Stop'

function Set-WereadKey([string]$Key) {
  if ([string]::IsNullOrWhiteSpace($Key)) {
    throw "WEREAD_API_KEY cannot be empty."
  }

  [Environment]::SetEnvironmentVariable('WEREAD_API_KEY', $Key, 'User')
  $env:WEREAD_API_KEY = $Key
}

Write-Host '微信读书本地配置' -ForegroundColor Cyan
Write-Host ''
Write-Host '请粘贴你的 wrk-... key，输入时不会回显。'

$secure = Read-Host -AsSecureString 'WEREAD_API_KEY'
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  Set-WereadKey $plain
} finally {
  if ($bstr -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

if ($SessionOnly) {
  Write-Host ''
  Write-Host '已设置当前会话变量。因为你传了 -SessionOnly，这次没有写入用户环境变量。' -ForegroundColor Yellow
} else {
  Write-Host ''
  Write-Host '已写入用户环境变量 WEREAD_API_KEY。新开的终端会自动读取。' -ForegroundColor Green
}

Write-Host ''
Write-Host '现在可以测试：'
Write-Host '  node tools/weread-export.mjs search 现代性与大屠杀'
