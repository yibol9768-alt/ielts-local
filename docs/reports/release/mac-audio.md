# Mac 虚拟机音频验收

macOS 13.7.8 已把 `Apple Virtual Sound Device` 识别为默认麦克风和扬声器，输入、输出均为双声道 48 kHz。已安装的「雅思训练」0.1.0 实测播出了听力和同一单词的英、美发音。口语页录到了宿主注入的英语语音，经本地识别后把文字填回作答框。本人录音用 macOS `afplay` 回放并由宿主重新录下。应用的口语页暂无本人录音的回放入口。 macOS 设备信息（`reports/mac-audio/macos-audio-devices.txt`） · 录音回填（`frontend/screens/mac-audio-speaking-transcript.png`）

## 虚拟机改动与恢复

- 以 systemd 主进程、QEMU 的 `-name macos13`、`~/macvm/run/qmp.sock` 和 VNC :3 交叉确认了目标。旧 PID 为 `4052216`，通过虚拟机内的 `sudo shutdown -h now` 正常关机，SSH 随关机断开，systemd 记录退出码 0。新 PID 为 `246085`。开机时在 OpenCore 选择已有的 `Macintosh`，随后验证 SSH、VNC 的 `RFB 003.008` 握手与桌面画面。
- 在 启动脚本（`~/macvm/start-macos.sh`） 增加 `virtio-sound-pci,streams=2` 和 QEMU 的 `pa` 后端。Ventura 自带的 `AppleVirtIO` 声音驱动匹配该设备。现有 QEMU 8.2.2 缺少 PulseAudio 模块，我从同版本 Ubuntu 包提取 `audio-pa.so`，放进这台 Mac 专用的模块目录。 [QEMU VirtIO Sound](https://www.qemu.org/docs/master/system/devices/virtio/virtio-snd.html) · [Quickemu 的 macOS 音频说明](https://github.com/quickemu-project/quickemu/wiki/03-Create-macOS-virtual-machines#audio-support)
- PulseAudio 启动脚本（`~/macvm/audio/start-pulse.sh`） 建立单独的本地服务。QEMU 输出到 `macvm_out`，宿主从其 monitor 录音。宿主把 WAV 送到 `macvm_mic_feed`，QEMU 从其 monitor 取样并送给虚拟机麦克风。预检和上线后的 QMP `query-audiodevs` 均显示 PA 后端及两条路由。 [QEMU 后端参数](https://www.qemu.org/docs/master/system/invocation.html)
- 原脚本和原进程的完整启动参数分别备份在 start-macos.sh.before-audio（`~/macvm/audio/backup/start-macos.sh.before-audio`） 和 launch-before-audio.sh（`~/macvm/audio/backup/launch-before-audio.sh`）。需要临时停用音频时，在正常关机后以 `MACVM_AUDIO=0` 运行启动脚本。要按原运行参数启动，可在关机后运行备份中的完整启动脚本。
- 关机后用 `qemu-img check -f qcow2 ~/macvm/offline-ventura/ventura.qcow2` 检查镜像，返回 `No errors were found on the image`。启动后运行 `diskutil verifyVolume /System/Volumes/Data`，APFS 检查退出码为 0。 APFS 校验输出（`reports/mac-audio/apfs-verify.txt`）

## 应用实测

下表 RMS 包含每段采集里的静音，按 PCM 满刻度计。频谱取 100–4000 Hz 的功率占比。完整的时长、峰值、频谱和包络对比见 测量 JSON（`reports/mac-audio/measures.json`）。

| 测试 | 结果 | RMS | 证据 |
|---|---|---:|---|
| macOS 输出 | `afplay` 播放 eSpeak NG 生成的英语，宿主录到输出。语音频段功率占 97.4% | −26.6 dBFS | WAV（`reports/mac-audio/system-output.wav`） |
| 听力 | 本地原创模考《Eldermere Fold Community Centre Room Booking》，播放器推进到 6.28 秒，题目音轨总长 374.705 秒 | −29.6 dBFS | WAV（`reports/mac-audio/app-listening.wav`） · 截图（`frontend/screens/mac-audio-listening.png`） |
| 单词英音 | 点击 `hand` 的「英」，解码和播放包内 `en-GB.mp3` | −33.7 dBFS | WAV（`reports/mac-audio/app-vocab-gb.wav`） · 截图（`frontend/screens/mac-audio-vocab-gb.png`） |
| 单词美音 | 点击同一词的「美」，解码和播放包内 `en-US.mp3` | −32.1 dBFS | WAV（`reports/mac-audio/app-vocab-us.wav`） · 截图（`frontend/screens/mac-audio-vocab-us.png`） |
| 口语麦克风 | 宿主注入 5.38 秒的已知英语，应用的 `MediaRecorder` 产出 65,466 字节 WebM/Opus。解码后 PCM 为 19.38 秒，语音频段功率占 98.4% | −24.2 dBFS | 注入 WAV（`reports/mac-audio/mic-source.wav`） · 宿主输入监听（`reports/mac-audio/mic-feed-monitor.wav`） · 应用 WAV（`reports/mac-audio/app-speaking.wav`） · 原始 WebM（`reports/mac-audio/app-speaking.webm`） · 录音截图（`frontend/screens/mac-audio-speaking-recording.png`） |
| 口语转写 | 应用的 `/ai/transcribe` 通过 SSH 回环转发调用本地 PocketSphinx，日志状态 `OK`，耗时 5.25 秒，文字回填至应用。输入是 “The library is open every day. I like to read books and learn new words.”，识别为 “like greg is open every day i like to read the books and learn new words” | — | 转写截图（`frontend/screens/mac-audio-speaking-transcript.png`） |
| 本人录音回放 | 将应用录音的 PCM 复制给 macOS，由 `afplay` 从虚拟扬声器回放，再由宿主录下 | −30.5 dBFS | 回放 WAV（`reports/mac-audio/app-speaking-replay.wav`） |

应用验收使用已有的 0.1.0 安装包。其 ASAR 的 SHA-256 与本机发布载荷一致，`codesign --verify --deep --strict 'Applications/雅思训练.app'` 通过。听力使用公开原创模考题包 v2，词书使用「话题词 · 通用表达」v4。两包经应用的下载、校验、安装入口从本地题库源站装入，测试后恢复原题库地址。录音使用 Electron 真设备。测试结束后删除临时转写配置、关闭 SSH 转发和调试端口，应用以 4096 帧缓冲参数重新打开。

## 复查命令

在项目目录中运行。先退出应用，以测试参数重新打开。SSH 转发与转写服务各在一个终端运行，其余命令在第三个终端执行。应用验收脚本通过已安装应用的本地 CDP 端口操作实际窗口，并由 QMP 保存原生截图。本地转写验收覆盖真实音频识别和应用回填，生产转写服务状态待验证。

```bash
ssh -F ~/macvm/ssh/config macos-vm 'system_profiler SPAudioDataType'
PULSE_SERVER="unix:$HOME/macvm/audio/pulse/runtime/native" pactl list short sources
ssh -F ~/macvm/ssh/config macos-vm \
  'open -a "Applications/雅思训练.app" --args --remote-debugging-port=29248 --audio-buffer-size=4096'
ssh -F ~/macvm/ssh/config -N \
  -L 127.0.0.1:29248:127.0.0.1:29248 \
  -R 127.0.0.1:28780:127.0.0.1:18780 \
  -R 127.0.0.1:28920:127.0.0.1:28920 macos-vm
systemd-run --user --scope -p MemoryMax=6G /usr/bin/python3 reports/mac-audio/asr-server.py
ssh -F ~/macvm/ssh/config macos-vm \
  'curl -fsS http://127.0.0.1:28080/ai/configs -H "Content-Type: application/json" --data-binary @-' <<'JSON'
{"id":"mac-audio-qa","name":"Mac 音频验收","baseUrl":"http://127.0.0.1:28920/v1","model":"deepseek-v4.1-flash","transcriptionModel":"pocketsphinx-en-us"}
JSON
node reports/mac-audio/qa-mac-audio.mjs packs
node reports/mac-audio/qa-mac-audio.mjs listening
node reports/mac-audio/qa-mac-audio.mjs vocabulary
node reports/mac-audio/qa-mac-audio.mjs speaking
ssh -F ~/macvm/ssh/config macos-vm \
  'curl -fsS -X DELETE http://127.0.0.1:28080/ai/configs/mac-audio-qa'
python3 reports/mac-audio/measure.py
```

转写测试服务（`reports/mac-audio/asr-server.py`） 使用从 Ubuntu 包解出的 PocketSphinx 及英语声学模型，路径在 `~/macvm/audio/asr-deb/usr`。`speaking` 用 `paplay --device=macvm_mic_feed` 注入语音，`listening` 和 `vocabulary` 用 `parec --device=macvm_out.monitor` 采集声音。回放检查用 `scp` 把 `app-speaking.wav` 复制到访客机，再运行 `afplay`，同时在宿主采集同一输出 monitor。

## 剩余问题

1. 首次点击录音时，macOS 权限弹窗仍在等待，应用已经开始计时。若此时结束录音，应用会上传仅含容器头的 WebM，转写服务无法解码。本次通过系统弹窗给测试应用授予了虚拟麦克风权限。 权限弹窗和转写错误（`frontend/screens/mac-audio-microphone-permission.png`）
2. 默认缓冲的一次录音只解出了 1.74 秒 PCM，CoreAudio 同期记录 I/O 周期超时。使用 `--audio-buffer-size=4096` 并尝试放大 CoreAudio 缓冲后取得上表结果。成功样本仍有 116 处超过 30 毫秒的 Opus 包间空档，最长 654 毫秒。宿主当时 CPU 调度压力较高，音频的连续性仍需复测。 [Chromium 的 Mac 音频缓冲选择](https://chromium.googlesource.com/chromium/src/media/+/master/audio/mac/audio_manager_mac.cc)
3. 口语作答回顾页只有转写编辑、示范朗读和评分入口。回放验收使用了应用实录的 WAV 和 macOS 播放器。应用代码保持现有版本。
