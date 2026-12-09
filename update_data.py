# -*- coding: utf-8 -*-
"""抓取体彩官方大乐透历史开奖，刷新 data.js。"""
import json
import urllib.request

URL = ("https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry"
       "?gameNo=85&provinceId=0&pageSize=60&isVerify=1&pageNo=1")
HEAD = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        "Referer": "https://static.sporttery.cn/"}


def main():
    req = urllib.request.Request(URL, headers=HEAD)
    raw = json.load(urllib.request.urlopen(req, timeout=20))
    lst = raw["value"]["list"]
    out = []
    for it in lst:
        res = it["lotteryDrawResult"].split()
        rec = {"n": it["lotteryDrawNum"], "d": it["lotteryDrawTime"],
               "f": [int(x) for x in res[:5]], "b": [int(x) for x in res[5:7]]}
        if it.get("poolBalanceAfterdraw"):
            rec["pool"] = it["poolBalanceAfterdraw"]
        for p in it.get("prizeLevelList") or []:
            if p.get("prizeLevel") == "一等奖":
                rec["h"] = [int(p.get("stakeCount") or 0), p.get("stakeAmountFormat") or ""]
                break
        out.append(rec)
    with open("data.js", "w", encoding="utf-8") as f:
        f.write("const DRAWS = " + json.dumps(out, ensure_ascii=False) + ";")
    print("已更新 %d 期，最新第 %s 期（%s）" % (len(out), out[0]["n"], out[0]["d"]))


if __name__ == "__main__":
    main()
