Option Explicit
Dim shell, files, root, entry, logDir, log, errorCode
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
entry = files.BuildPath(root, "server\dist\index.js")
shell.CurrentDirectory = root
shell.Environment("PROCESS")("LOCALFORGE_LAUNCH_SILENT") = "1"
On Error Resume Next
shell.Run "node.exe --import ./scripts/start-workbench.mjs """ & entry & """", 0, False
If Err.Number <> 0 Then
    errorCode = Hex(Err.Number)
    logDir = shell.Environment("PROCESS")("LOCALFORGE_DATA_DIR")
    If logDir = "" Then logDir = files.BuildPath(root, "data")
    If Not files.FolderExists(logDir) Then files.CreateFolder logDir
    Set log = files.OpenTextFile(files.BuildPath(logDir, "launcher-error.log"), 8, True)
    log.WriteLine "[" & Now & "] Cannot start node.exe (0x" & errorCode & "). Check your Node.js installation and PATH."
    log.Close
    WScript.Quit 1
End If
