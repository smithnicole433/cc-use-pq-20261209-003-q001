# 宿舍洗衣预约台

学生在同一页面查看宿舍洗衣间、选择服务日并预约。运营人员可为未来时段登记停机。已有票据会显示受影响原因，用户可从原票改约或取消。交班页按设施和时段汇总余位、预约及安置结果，可下载 TSV。

## 在本机运行

项目使用 Node.js 22.23.4、Rollup 3.29.5、Playwright Core 1.56.0。启动及测试使用锁定的已安装依赖。

- `npm start` 监听 `http://127.0.0.1:4173`。首次构建保存在 `build/`。
- `npm test` 验证资格与容量、并发时的预约规则、重复提交、交班及档案读回。
- `npm run build` 生成整包与按需包。使用 `/?delivery=full` 对照整包页面。
- `npm run acceptance` 在真实 Chromium 的移动视口、冷缓存及约 650 Kib/s 下行工况下，核对两种包的首屏脚本传输、布局偏移和同一预约、停机、改约、交班流程。默认使用镜像内 Chromium 1194，可用 `CHROMIUM_EXECUTABLE` 指定可执行文件。

`CAMPUS_STATE` 可指定档案路径，默认 `.state/journal.json`。一个本地进程负责一个档案文件。此工作台仅监听本机回环地址，使用虚构学生和运营入口，身份选择仅供演示。

## 办理规则

按中国标准时间开放当天起 14 个服务日。每名学生在每个服务日可保留一张有效或待安置票。宿舍洗衣间按所在宿舍开放。活动中心为共享设施。已开始的时段停止接受预约和有效票取消。

同一时段的停机不能重叠。停机会取消该时段的容量并将原有预约转为待安置。恢复重新开放余位，原票保持待安置，学生可查看同日可选时段并按当前票面改约。票号和历史记录保留，旧票面操作返回当前版本。若重发同一操作编号和请求，则返回原回执。

## 服务接口

- `GET /api/residents/<身份>/availability?day=<服务日>` 提供资格、状态及余位。
- `GET /api/residents/<身份>/tickets` 返回个人票据，附加 `/<票号>` 可读历史与替代时段。
- `POST /api/residents/<身份>/book` 接受 `request`、`room`、`day`、`start`。
- `POST /api/residents/<身份>/move/<票号>` 在预约字段上增加当前 `revision`。取消使用 `POST /api/residents/<身份>/cancel/<票号>`，只提交 `request` 和 `revision`。
- `GET /api/maintenance` 查停机单。向同一路径提交 `request`、`room`、`day`、`starts`、`reason` 登记停机；向 `/api/maintenance/<停机号>` 提交 `request`、`reason` 恢复。
- `GET /api/handoff?day=<服务日>` 查询交班数据。下载路径为 `/api/handoff/export?day=<服务日>`。
