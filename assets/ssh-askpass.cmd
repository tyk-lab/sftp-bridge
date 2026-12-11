@echo off
rem OpenSSH's prompt argument is intentionally ignored. Password-only auth is selected by the caller.
if defined SSH_ASKPASS_PROMPT exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference = 'Stop'; $request = [Net.WebRequest]::Create($env:SFTP_ASKPASS_URL); $request.Proxy = $null; $request.AllowAutoRedirect = $false; $request.Timeout = 5000; $request.ReadWriteTimeout = 5000; $request.Headers['Authorization'] = 'Bearer ' + $env:SFTP_ASKPASS_TOKEN; $response = $request.GetResponse(); try { $response.GetResponseStream().CopyTo([Console]::OpenStandardOutput()) } finally { $response.Dispose() }"
exit /b %ERRORLEVEL%
