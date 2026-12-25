# 制作手册

## 环境

macOS，Apple Command Line Tools 的 clang++ 与 CoreGraphics、CoreText，苹方，FFmpeg 和 ffprobe（需 libx264、AAC），uv 和 Python 3.12。运行 `sh "$S/scripts/setup.sh"` 将固定版本的依赖安装到 ~/.local/share/gouache-story-video/venv。可通过 GOUACHE_ENV 指定另一独立环境。以后直接运行 scripts/go 即可。

默认离线模型位于 ~/Library/Application Support/Freefall/models/whisper-small-quantized。可把 GOUACHE_MODEL 指向等价的中文多语言 Whisper ONNX 目录，包含 encoder_model_quantized.onnx、decoder_model_merged_quantized.onnx、config.json、added_tokens.json、vocab.json。模型由本机提供，未打包进技能。缺少模型时先找已安装的本地转写工具生成原速 SRT，或使用现成的字幕。不要擅自上传录音。若没有本地转写途径或字幕，说明缺少的依赖。

## 时间轴

prepare 输出的 speech.wav 是单声道处理后的人声。plan.json 所有时间均为成片秒数。每秒 60 帧，每帧 800 个采样。frames 依据实际处理后的波形确定，默认多留 39 帧收尾。修改速度须重新 prepare。语音识别在停顿附近按段切分，句内按文字比例和静音间隙估算，未做逐字强制对齐。pauses 只提供修订线索。分段边界处尤其要检查漏字、重字、误识别和提前换句。

- captions 每项为 [起始秒, "字幕"]，延续至下一条。首条在 0 秒，空档用 "_"。建议简体中文每条 6–15 字，最长 21 个字符，完整短句优先。字幕与切镜可错开。
- shots 每项为 [起始秒, "场景ID", "运镜", [[相对本镜秒, "音效"], ...]]。首镜在 0 秒，下一镜开始即前镜结束。各时间点严格递增。停、切都保持相机稳定，其余可选缓推、拉远、快推、横移。切镜由时间轴自动完成。
- 音效可选按键、落子、翻页、提示、风浪。无音效用 []。同一镜可多次安排。声音对准按钮落底、棋子接触、页边翻转等事件，相差尽量在三帧以内。fx_db 可选，默认 −13.5 dB。
- 示例 [2.31, "join", "切", [[0.78,"落子"],[1.41,"落子"],[2.05,"落子"]]] 对应三块木板先后搭上桥梁。见 example/。按本次录音重排时码。
- 同一段录音也能用 [五镜版](example-cat/frames.jpg) 表现。对照 [五镜分镜](example-cat/plan.json) 和 [五镜绘制代码](example-cat/custom.hpp)，比较橘猫木匠的分格动作与四镜版的木板特写。示例只供选用，勿直接覆盖新项目。

## 绘制

脚本把 assets/engine 中的资源复制到 J 并编译。被复制的源文件会在每次渲染时刷新，项目新增绘图写入 J/custom.hpp。可把自定义函数拆成 .hpp 并在其中 include。使用 bool custom(const string& n) 按场景名判断，画完返回 true，不匹配返回 false，随后进入内置场景。优先使用独立 ID，未知 ID 会停止渲染。

- 逻辑画布 540×960，输出放大两倍。画面剪裁于 x=18–522、y=32–757，圆角 14。人物五官和文字离边缘留余量。推镜时留出约 14% 的变化。字幕固定在下方，无需在画面里重复绘制。
- sec 是全片秒，p 为本镜进度 0–1，t 为本镜实际经过秒数乘 1.08（继承原片动画计时，独立于新录音语速）。用 sm(p) 做全镜变化，用 e(起点,持续时间) 做局部缓动，pop(起点,持续时间) 做回弹。按实际成片秒定位的动作要将参数乘 1.08。z 是周期摆动。避免在剧情代码依赖固定的影片时刻。
- 从 assets/engine/film.cpp 查看 panel、box、poly、line、curve、oval、txt、star、cat、screen 等参数。push(x,y,缩放,弧度,纵向额外缩放) 后用 end() 恢复。panel 增加干刷。每帧先铺满画幅再画动态物体，装饰用固定种子 rnd(i)。使用云、水波、衣物摆动、光点或机械传动做次要动作。
- scenes.hpp 调度所有内置场景，chapter.hpp、second.hpp、last.hpp、end.hpp 提供复用组件。先检查对应函数是否写死“黎曼猜想”、AI、年份、页数或其他标签。若有，重组基础组件，在 custom.hpp 写出新版本。不要将新题材硬塞给旧标签。

## 复验和修订

preview 中 p0、p1、p2 分别在每镜 18%、65%、90% 抽帧，每页最多 5 列、20 镜。另从真实成片抽查接缝、动作间隙及无字幕尾画。修订镜头数量时只看本次生成的页。字幕、分镜、配乐都以 plan.json 为准。render 每 30 秒缓存一段，输入内容变化时自动生成新缓存。最终目录按成片内容哈希命名。J 为私有制作目录，不要并发写同一个目录。

门禁拦截中间连续近空白、过多蓝紫背景、长片缺乏镜内动作。先在 gate.json 找 blank_runs_s、worst_window_start_s、cut_times_s。检查是否场景未画满、动画在开头就完成、字幕脱离动作。改物体运动或信息揭示顺序，保留合理的阅读停顿。短于 20 秒的片段动作偏少仅提示，仍须实看。固定页框常由纸白边和字幕带触发，逐项解释。对混音失败要检查原录音是否过载、人声是否被音乐遮蔽、fx_db 是否过高。再次编码后复测。

长录音先做语义章节规划，维持统一母题，优先在同一时间轴完成。特别长的片子若超出内存、磁盘或门禁分析能力，按完整句拆章，跨章保持帧率及增益，最后按整片时间偏移字幕并复查接缝。自动检查不验证事实、情节、授权或语义准确性。

纹理已内置。如需重建，可用本环境的 Python 执行 `"$S/scripts/texture.py" "$J/newpaint"`，输出到新的文件并与 assets/engine/paint 比较。
