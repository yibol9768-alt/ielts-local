// 网页构建（vite --mode web）的入口副作用：必须在其它模块之前执行（lib/api.ts、lib/coach 在导入时读取 window.trainer）。
import { installWebTrainer } from "./bridge";
import "./fresh";
installWebTrainer();
