# DeckMacro 0.3.1 · Steam Deck 宏录制与逐步编辑器

这是一个独立 Decky Loader 插件，不依赖罗技软件或 Steam Input 的宏编辑界面。中文界面，适用于 Steam Deck 与 Legion Go S 的游戏模式的快捷访问菜单设计。

**实验版提醒：** 前端已用 Decky 官方构建工具编译并通过 TypeScript 检查；47 项自动化测试覆盖录制、编辑数据、回放、循环、原生背键报文解析、四键独立绑定、急停、切换和 Linux ABI。开发环境没有 Steam Deck、SteamOS、/dev/input、/dev/hidraw 或 /dev/uinput 真机设备，尚未进行硬件联调。请先在没有反作弊的单机游戏或控制器测试页面试用，不要用于违反游戏规则的场景。

## 下载与安装（不需要自行编译）

- [最新版插件 ZIP（固定直链）](https://github.com/Lukeca12/DeckMacro/releases/latest/download/DeckMacro.zip)
- [备用固定直链](https://raw.githubusercontent.com/Lukeca12/DeckMacro/main/releases/DeckMacro.zip)
- [GitHub Releases 版本记录](https://github.com/Lukeca12/DeckMacro/releases)

在 Decky → Settings → Developer → Install from URL 中可以粘贴固定直链安装。若 URL 安装失败，请先下载 ZIP 再选择 Install Plugin from ZIP File。更新前建议备份宏数据。

1. 将 `DeckMacro.zip` 复制到 Steam Deck 的 Downloads 文件夹。不要解压，也不要选择 source 源码包。
2. 切换到 Gaming Mode（游戏模式），按 … 打开快捷菜单，选择 Decky 的插头图标。
3. 进入 Decky 的齿轮设置，在 General 开启 Developer Mode（如果已经开启可跳过）。
4. 进入 Developer，选 Install Plugin from ZIP File，浏览至 Downloads，选择本 ZIP 后确认。
5. 返回 Decky 插件列表，打开 DeckMacro。若未出现，可重启 Steam Deck 后再试。

该插件后端使用 Decky 的 root 标志，是因为 Linux 输入设备和虚拟手柄的访问可能需要 root 权限。程序仅在用户主动检查更新时访问 GitHub，不安装额外包、不修改 SteamOS 的只读系统分区，不独占抓取手柄输入，也不记录键盘和鼠标。原生模式只读打开 Valve 原生 Deck HID 控制器并解析数字按钮；不会向原生手柄发送 HID 报告。宏和背键配置分别保存在 Decky 插件设置目录的 macros.json 与 back_bindings.json。

## 第一次使用

1. 先启动准备使用的单机游戏，再打开 DeckMacro，建议选择与掌机匹配的原生 HID 或自动模式。自动选择优先尝试原生 HID，失败时回退到 evdev 手柄。刷新设备可查看列表。
2. 点击“开始录制新宏”。留在插件实时录制页面，默认 3 秒后开始记录。
3. 在实时录制页面按需要的手柄序列。录制第一条动作的延时为 0，后续动作保存相对于前一动作的时间差。
4. 同时按下 L3 + R3（两个摇杆按键）停止并保存。不要把这组组合键用作宏内容；连续的结尾停止键会被移除。
5. 打开插件，录制的宏会出现在“我的宏”列表，点击“编辑当前宏”。
6. 编辑、保存后设置触发组合键（默认 L1 + R1）、循环次数（0 为无限）、循环间隔，然后启用游戏内快捷键；或直接选择 3 秒后回放。
7. 再次按触发组合键可以取消当前回放；同时按 L3 + R3 停止并解除快捷键。也可以打开插件点停止。后端会松开虚拟手柄上仍按住的所有按钮。

## v0.3.1：背键绑定修复、触发方式和延时编辑

- 进入背键配置，点击「关联宏」进入独立列表，选中宏后选择触发方式；点击「保存绑定」立即保存，或「保存并启用背键」开启监听。不会自动关闭 Decky 菜单；可以查看启用结果、最近识别背键及当前运行键，再自行返回游戏。
- 三种触发方式：短按执行一次；短按无限循环，再按停止；按住重复，松开立即停止并释放虚拟按键。循环间隔可分别配置。
- 录制结束直接点击「编辑录制结果 / 修改延时」，选择时间线中的动作，修改与上一步的间隔（毫秒）、按住时间，或使用快捷增减和前后步骤按钮；点「保存整个宏」应用。
- 自动化测试通过；真实设备的背键识别与游戏内回放仍需现场测试。

## v0.3.0：清晰的页面导航与插件内更新

- 首页保留状态与四个功能入口：录制宏、我的宏、背键绑定、设置。
- 宏列表选择后进入详情；编辑器单独显示动作时间线，点具体步骤进入动作/按键/延时编辑。运行与触发设置独立。
- 背键列表分别进入每个背键配置页；输入选择、录制倒计时、设备诊断和软件更新都在设置。
- 设置 → 软件更新 → 检查更新 → 更新到新版。仅检查 Lukeca12/DeckMacro 的 GitHub 正式 Release，使用版本固定的 ZIP 和 GitHub 提供的 SHA-256，调用 Decky Loader 原生安装确认接口，不自行解压或替换插件文件。
- 插件内更新依赖当前 Decky 版本提供的内部安装路由；如果不可用，继续使用原安装 URL。此项尚未在实体设备进行完整更新测试。
- 从 v0.2.3 升到 v0.3.0 仍需使用原安装地址，首次装上支持更新功能的版本后才能在插件内检查升级。

## v0.2.3：Legion Go S 与实时录制

- 支持 Legion Go S 的原生游戏手柄 HID（1a86:e310/e311，USB 接口 06）及 InputPlumber Deck-UHID 虚拟手柄（28de:12ff），自动选择优先探测 Legion Go S，再尝试 Steam Deck 与 evdev。
- 录制不再自动关闭 Decky。倒计时后在实时录制页面显示按键状态、最近 40 条按下/松开动作、动作前延时、累计步骤。
- 触摸屏「停止并保存」或 L3+R3 保存；触摸屏「取消录制」放弃；已保存后可直接进入编辑器。
- 如果原生或 evdev 不产生事件，选择「Steam 菜单按键（备用录制）」：仅在实时页面接收 Steam UI 的按键事件，按键可用性与 Steam UI 版本有关，不能用于后台快捷键。
- Legion Go S 显示 Y1/Y2 两个独立背键绑定（原生或虚拟 HID）；Steam Deck 仍保留四背键。
- 仅只读访问输入设备，不修改 InputPlumber、SteamOS 或手柄固件。
- 参考协议：https://github.com/ShadowBlip/InputPlumber/tree/main/src/drivers/legion_go_s 以及 https://github.com/ShadowBlip/InputPlumber/blob/main/src/input/target/steam_deck_uhid.rs 。尚未经实机验证。

## v0.2.2：root 权限与单步触发

- 使用 Decky 的 `root` 标志请求后端 root 权限；更新后请重启 Steam Deck，诊断确认 UID 为 0。
- 原生 HID 在 sysfs 查找之外直接使用 HIDIOCGRAWINFO 识别 Valve 28DE:1205，诊断列出全部 hidraw 和 event 节点，便于区分设备缺失与权限问题。
- 手动编辑默认添加「触发」：一个步骤自动按下并松开，按住时间默认 80ms（可改 1–600000ms），动作前延时独立；旧录制仍保留按下和松开步骤。
- 自动选择模式下无实体输入时，允许最长 60 秒、有限次数的直接回放，必须在插件菜单中停止；此时 L3+R3 急停和背键触发不可用。无限循环仍要求输入设备。
- root 权限不会凭空创建设备节点；若重启后仍找不到节点，请提供完整诊断截图，不需要修改系统权限。

## v0.2.1：找不到手柄的修复

- 录制、普通组合键回放和直接回放不再要求先存在 Steam Virtual Gamepad；支持原生 HID 输入。
- 「输入设备诊断」检查原生 HID 报告、匹配节点、evdev 手柄、root 权限及 /dev/uinput。
- 原生 HID 录制支持 A/B/X/Y、L1/R1、L2/R2 数字全按下、L3/R3、View/Menu 及方向键；不录制摇杆/扳机连续模拟量。
- 如果仍无法使用，请提供输入设备诊断结果，并注明是否在游戏模式；无需重装系统或改系统权限。
- 失去原生输入流时停止回放或保存已录制部分；不发送 HID 写入指令。

## v0.2.0：四个背键分别绑定

1. 正常录制或创建四组不同的宏（也可只配置一部分）。
2. 在 DeckMacro 顶部的「四个背键绑定」分别为 L4、L5、R4、R5 选择宏。
3. 选择要编辑的背键，分别设置该键的循环次数和循环间隔；0 次表示无限循环。
4. 点「保存并启用背键」，返回游戏；短按对应背键开始播放。
5. 同一背键再次按下时取消当前宏；按另一个已绑定背键会释放上一宏的按键后切换到新宏。L3 + R3 停止全部并解除。首次同时按下多个背键时优先顺序为 L4、L5、R4、R5。
6. 重启或重新启动插件后，四键绑定仍保留，但为安全起见需要手动启用。若背键已有 Steam Input 游戏动作，建议取消该映射，避免同时执行游戏原动作；插件不会屏蔽实体输入。
7. 若提示未收到原生手柄报告，请在游戏模式下重试；当前版本的原生识别尚未经真机验证。

原生报告布局参考 Linux hid-steam 驱动说明和 SDL Steam Deck HIDAPI 的按键定义（只读解析，不发送配置指令）：
- https://github.com/torvalds/linux/blob/master/drivers/hid/hid-steam.c
- https://github.com/libsdl-org/SDL/blob/main/src/joystick/hidapi/SDL_hidapi_steamdeck.c

## 宏编辑规则

每一步由“动作 / 按键 / 动作前延时（毫秒）”组成；触发还可设置按住时间。例如：
| 步骤 | 动作 | 延时 |
|---|---|---|
| 1 | A 按下 | 0 ms |
| 2 | A 松开 | 80 ms |
| 3 | X 按下 | 250 ms |
| 4 | X 松开 | 60 ms |
| 5 | 等待 | 500 ms |

- 触发会自动按下、等待指定的按住时间、松开。延时是动作执行前等待的时间，不是按住的时间。要让 A 保持 80ms，紧接着设置 A 松开、延时 80ms。
- 组合键：先按下 A，再以 0ms 或指定延时按下 X，最后分别松开。
- 支持改动作类型、改按键、改延时、插入前/后步骤、单步触发（按下+松开）、插入等待、复制步骤、删除步骤、前移/后移。
- 支持宏重命名、创建、复制、删除以及持久化保存。
- 一组宏最多 6000 步，总延时最多一小时；最多 100 组宏。
- Linux 用户空间回放不是实时系统；毫秒是设置粒度，不保证物理输出没有任何抖动。

## 当前支持与局限

- 标准数字按钮：A/B/X/Y，L1/R1，L3/R3，View/Menu，方向键。
- L2/R2 支持数字化阈值（适用的输入源），不保存模拟按压力；摇杆方向连续轨迹、触控板和陀螺仪暂未支持。L4/L5/R4/R5 是独立的宏触发器，不作为虚拟手柄回放步骤。
- 可选原生 HID 或标准 Linux gamepad evdev 输入。Steam Input 转换的设备可能在游戏外不存在；原生 HID 也取决于 SteamOS 驱动暴露的报告，需真机验证。
- 回放使用独立的 Xbox 风格虚拟手柄，名字为 `DeckMacro Virtual Gamepad`。创建虚拟手柄的目的是不破坏原手柄的正常输入。部分游戏可能不接收第二个控制器；可尝试在 Steam 的控制器设置中调整控制器顺序，或者启动游戏之前先启用快捷键。重新排序后原手柄的游戏内角色可能变化，取决于游戏。
- 快捷键不会屏蔽传入游戏的实体按键；请选择不与游戏冲突的组合键。
- 不会自动按游戏绑定配置，也不会跨重启自动启用宏。需要用户明确启用。
- 若输入设备断开、输入缓冲区溢出、插件卸载或回放异常，程序停止回放并释放虚拟按键。
- 暂无真机兼容性保证。如无法录制，请返回游戏后刷新并手动选择正确的设备；如无法回放，请确认虚拟手柄出现、游戏支持该手柄，以及 /dev/uinput 对 Decky 后端可用。无需修改系统配置。若不能正常工作，关闭插件并在 Decky 设置中卸载。

## 卸载

先在插件中停止回放/解除快捷键，再进入 Decky 设置的插件管理，选择 DeckMacro 卸载。Decky 可能保留插件的设置文件（例如宏数据）。欲清除宏可先在插件中删除，或者备份后由本人删除对应设置目录。

## 开发

源码包包括 TypeScript、Python、依赖锁文件和自动化测试；安装包已包含 dist/index.js，无需在 Steam Deck 上安装 Node 或编译器。

在源码目录中：
```bash
npm ci
npm run typecheck
npm run build
python3 -m unittest -v test_engine.py test_back_buttons.py test_native_record.py
python3 scripts/package.py
```

Decky API/界面参照官方开源模板规范：https://github.com/SteamDeckHomebrew/decky-plugin-template 。使用标准 Linux evdev 和 uinput，无第三方运行时 Python 包依赖。
