# Bennett 额度提示扫描优化

适用于本机 Bennett UI Improvements 1.2.4。补丁沿用已有的额度扫描和升级提示修复。主窗口不可见时暂停扫描，重新显示后补扫一次。主窗口和 guest 每个候选节点只读取一次几何尺寸。

| 脚本 | SHA-256 |
| --- | --- |
| 应用补丁前 | `db20e70f1baba109c29f1815d7d58189a00797df529afd18beba7685741a6172` |
| 应用补丁后 | `ce4b02a1e6dac850ed6475a86e29715dbd68fd853e5a1506d2811fcc095a3ed2` |

Edge 对照使用 100 个普通提示和 1 个额度提示。隐藏窗口中的尺寸读取从 202 次降到 0 次，重新显示后读取 101 次。额度提示、普通提示、二次隐藏和清理均通过回归。

补丁文件为 `bennett-quota-visibility-performance.patch`。核对原脚本哈希后，在副本目录应用补丁。将 `BENNETT_SCRIPT` 指向补丁后的脚本，从仓库根目录运行 `node scripts/test-bennett-quota-visibility.cjs`。校验通过后可替换 `%APPDATA%\Codex++\user_scripts\market-bennett-ui-improvements.js` 并重新加载用户脚本。
