import { isSupportedProductUrl } from './capture.mjs';
import { InputError } from './formats.mjs';

const goodsId = url => url.searchParams.get('goods_id') || url.searchParams.get('goodsId');
const mismatch = () => new InputError('采集页面与请求商品不一致，或缺少分享链接跳转记录，未保存。请在插件重新采集当前商品页。',409);

// The paired extension reports the URL of the tab it opened. A path alone
// cannot identify a product: every share link may use the same goods2.html.
export function checkCaptureNavigation(requestUrl, sourceUrl, navigation) {
  if (!isSupportedProductUrl(requestUrl) || !isSupportedProductUrl(sourceUrl)) throw mismatch();
  const requested = new URL(requestUrl), captured = new URL(sourceUrl);
  const expectedId = goodsId(requested), actualId = goodsId(captured);
  if (expectedId) {
    if (expectedId !== actualId) throw mismatch();
    return {requested_url:requestUrl,captured_url:sourceUrl,identity_method:'goods_id'};
  }
  const share = requested.searchParams.get('ps');
  if (share && share === captured.searchParams.get('ps') && requested.hostname === captured.hostname) {
    return {requested_url:requestUrl,captured_url:sourceUrl,identity_method:'share_token'};
  }
  if (!share) {
    if (requested.href !== captured.href) throw mismatch();
    return {requested_url:requestUrl,captured_url:sourceUrl,identity_method:'exact_url'};
  }
  if (navigation?.requested_url !== requestUrl || !isSupportedProductUrl(navigation?.page_url)) throw mismatch();
  const resolved = new URL(navigation.page_url), resolvedId = goodsId(resolved);
  if (!actualId || !/^\d{1,30}$/.test(actualId) || actualId !== resolvedId) throw mismatch();
  return {requested_url:requestUrl,captured_url:sourceUrl,resolved_url:resolved.href,identity_method:'paired_browser_redirect'};
}
