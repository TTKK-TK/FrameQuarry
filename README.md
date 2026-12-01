# FrameQuarry · 镜头图谱

浏览器里的视频分镜工作台。打开一段本地影片，从波形跳到画面，手动拆分或合并镜头，然后把结果带回剪辑软件。视频解码和分镜计算都在本机完成。

**[打开工作台 · Live demo](https://ttkk-tk.github.io/FrameQuarry/)**　·　[命令行用法](docs/CLI.md)　·　[复测样片](docs/BENCHMARK.md)

**[剪点对拍](https://ttkk-tk.github.io/FrameQuarry/cues/)** 可以读取本地 WAV 和审片记录，把剪点与附近的敲击声配对。《Four Horizons》的三个剪点分别移动 +2、−2、+3 帧，预览后可把新清单带回主工作台。[看实测帧号与配对规则](docs/CUES.md)

**[转场实验室](https://ttkk-tk.github.io/FrameQuarry/transitions/)** 里还有一部 28 秒的原创短片《信号月台》。它有 6 个硬切、一次叠化、一次经黑场过渡，还有故意放进去的一帧闪白。可以改检测阈值，看多报和漏检如何变化，也可以打开自己的影片。[逐帧标注与测量结果](docs/TRANSITIONS.md)

![FrameQuarry 实际运行画面：播放器、画面变化波形和四张分镜](docs/workbench.jpg)

### 试一次

1. 打开工作台，等待 13 秒的原创样片分析完成。点击任意缩略图，播放器会跳到该镜头的起点。
2. 在波形上选择一个新位置，点击 **在播放处切分**，给新镜头起名。可以撤销、重做或合并相邻镜头。
3. 点击 **导出**。PNG 是带画面的分镜表，CSV 和 SRT 适合表格与字幕，EDL 和 OTIO 保存剪辑时间线。JSON 审片记录可以在下次打开同一素材时恢复。

需要断网使用时，在页脚点 **保存工作台供离线使用**。页面显示保存完成后，可断网重开同一网址、播放样片或分析本地文件。缓存里只有工具和自带样片。

有参考切点时，用[切点对比页](https://ttkk-tk.github.io/FrameQuarry/compare/)打开两份 JSON，调节时间容差，查看哪些切点匹配、哪些漏检、哪些多检。浏览器和命令行共用同一套一对一匹配算法。

### 检测到了什么

样片由仓库内的 [生成器](tools/make-demo.py) 绘制，四个镜头的真实切点是 **3.000、6.500、9.500 秒**。浏览器默认约每 0.2 秒取一帧，实测返回 **3.000、6.600、9.600 秒**。这衡量了该样片的时间定位误差；真实影片中的叠化、摇镜和短闪画面仍需复核。

检测器比较画面的颜色分布和分区颜色，过滤瞬时闪变，再挑出满足最短镜头长度的一组切点。浏览器每部影片最多采 640 帧；长片的采样间隔会增加，页面会显示实际间隔。需要更细取样时可以使用 FFmpeg 命令行版。

对于明显的硬切，点 **精调切点** 会在候选点附近重新解码。实测这段样片的三个边界细化至 3.000、6.500、9.500 秒。若画面渐变、特征不稳定或取样跨度太大，程序会保留原切点。已有镜头名会随镜头保留，整次精调可以撤销。

## 本地开发

安装 Node.js 20 或更新版本，在仓库目录运行以下命令。浏览器版无需安装 npm 依赖。

```sh
npm start
# 打开 http://127.0.0.1:4173
npm test
```

命令行分析和视频集成测试需要 FFmpeg 与 ffprobe。两者未安装时，Node 仍会运行其余测试，并标出跳过项。

### English

**FrameQuarry** is a local-first shot detection and review workbench. Import a clip, inspect the change signal, refine the edit points, and export a contact sheet or timeline. The demo contains an original deterministic film, its known edit points and a reproducible comparison. No account or upload is needed.
