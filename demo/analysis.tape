Output demo/analysis.gif
Set Shell bash
Set FontSize 17
Set Width 1120
Set Height 720
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms
Type "node dist/cli.js routes test/fixtures/laravel"
Enter
Sleep 2s
Type "node dist/cli.js deps test/fixtures/express --check"
Enter
Sleep 2s
Type "node dist/cli.js db test/fixtures/next --format mermaid --out /tmp/bati-demo-er.mmd"
Enter
Sleep 2s
