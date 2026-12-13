// localapp: 界面热更新的签名公钥（Ed25519）。私钥只在发布机上：~/.config/jfxz/ui-signing-key.pem（600），不进仓库。
// 换钥匙：新公钥加进列表、用全量更新发出去，等旧版本基本升级完再删旧公钥。
export const UI_PUBLIC_KEYS = Object.freeze({
  "ui-2026-12": `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAmH1S6gLxjdNEa2NTNx+iysd22ScBUe1PeyTqgXQCJmI=
-----END PUBLIC KEY-----
`
});
