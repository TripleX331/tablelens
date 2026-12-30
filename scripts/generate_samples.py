#!/usr/bin/env python3
"""Generate deterministic demo datasets for TableLens.

All data is synthetic and contains no real personal information. The orders,
events, workbook and Parquet samples use English demo values; the GBK customer
sample intentionally stays Chinese to exercise encoding detection.
Usage:
  python scripts/generate_samples.py             # ships the demo samples into public/samples
  python scripts/generate_samples.py --large     # additionally writes large/orders_1m.csv (gitignored)

Requires: openpyxl (bundled runtime). Parquet output additionally needs pyarrow;
the generator looks for it in scripts/.pydeps first.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import math
import random
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "samples"
sys.path.insert(0, str(Path(__file__).resolve().parent / ".pydeps"))

R = random.Random(20251228)

# Chinese name pools — used only by the GBK-encoded customer sample.
SURNAMES = ["王", "李", "张", "刘", "陈", "杨", "黄", "赵", "吴", "周", "徐", "孙", "马", "朱", "胡", "郭", "何", "高", "林", "罗", "郑", "梁", "谢", "宋", "唐", "许", "韩", "冯", "邓", "曹"]
GIVEN = ["雨桐", "子涵", "浩然", "思远", "嘉怡", "明轩", "若溪", "宸宇", "诗琪", "俊杰", "欣妍", "宇航", "梓萱", "博文", "静怡", "一诺", "佳宁", "晨曦", "可馨", "睿哲", "梦瑶", "景行", "安然", "知夏", "书瑶", "亦凡", "清妍", "皓轩", "语嫣", "牧之"]

# English names for the orders demo data (two weighted picks, same RNG shape as chinese_name).
FIRST_NAMES = ["Amelia", "Noah", "Olivia", "Liam", "Emma", "Ethan", "Sophia", "Lucas", "Mia", "Henry", "Ava", "Leo", "Chloe", "Owen", "Lily", "Jack", "Nora", "Ryan", "Ella", "Isaac", "Grace", "Caleb", "Ivy", "Mason", "Ruby", "Julian", "Hazel", "Theo", "Violet", "Eli"]
LAST_NAMES = ["Smith", "Johnson", "Brown", "Taylor", "Miller", "Wilson", "Moore", "Clark", "Lewis", "Walker", "Hall", "Young", "King", "Wright", "Lopez", "Hill", "Scott", "Green", "Adams", "Baker", "Nelson", "Carter", "Mitchell", "Perez", "Roberts", "Turner", "Phillips", "Campbell", "Parker", "Evans"]

REGIONS = ["East China", "North China", "South China", "Southwest", "Central China", "Northeast"]
REGION_W = [30, 22, 20, 11, 10, 7]
CHANNELS = ["Tmall", "JD", "Douyin", "Mini Program", "Offline Store"]
CHANNEL_W = [32, 26, 20, 14, 8]
CATEGORIES = ["Electronics", "Home & living", "Beauty & care", "Fashion & bags", "Fresh food", "Baby & toys"]
CATEGORY_W = [22, 20, 18, 17, 13, 10]
SALES_REPS = ["Ethan Carter", "Maya Lin", "Daniel Brooks", "Chloe Reed", "Marcus Hill", "Ava Bennett", "Leo Foster", "Nina Patel", "Owen Price", "Grace Kim", "Ryan Cole", "Lily Shaw"]
PAY_STATUS = ["Paid", "Refunded", "Pending"]
PAY_W = [86, 7, 7]
PRODUCT_LINES = ["Smart hardware", "Cloud services", "Enterprise software", "Accessories & consumables"]
CITIES = ["Shanghai", "Beijing", "Shenzhen", "Guangzhou", "Hangzhou", "Chengdu", "Nanjing", "Wuhan", "Xi'an", "Suzhou", "Chongqing", "Changsha", "Qingdao", "Xiamen", "Zhengzhou"]
# Chinese city list + customer-related pools stay Chinese for the GBK-encoded customer sample.
CITIES_CN = ["上海", "北京", "深圳", "广州", "杭州", "成都", "南京", "武汉", "西安", "苏州", "重庆", "长沙", "青岛", "厦门", "郑州"]
CITY_WEIGHTS = [16, 15, 12, 10, 9, 8, 6, 6, 5, 5, 4, 4, 3, 3, 3]
DEVICES = ["iOS", "Android", "Web", "Mini Program"]
DEVICE_W = [30, 38, 20, 12]
EVENTS = ["page_view", "search", "add_to_cart", "checkout", "purchase"]
EVENT_W = [44, 20, 15, 10, 11]
CITIES_EVENT = ["Shanghai", "Beijing", "Shenzhen", "Hangzhou", "Chengdu", "Guangzhou", "Wuhan", "Xi'an"]
EXPERIMENTS = ["Control", "Variant A", "Variant B"]
MEMBER_LEVELS = ["普通会员", "银卡会员", "金卡会员", "黑卡会员"]
MEMBER_W = [52, 27, 16, 5]
PREF_CHANNELS = ["天猫", "京东", "抖音", "小程序", "线下门店"]
PREF_W = [34, 26, 18, 14, 8]
NOTE_POOL = ["偏好周末收货", "需要电子发票", "老客户转介绍", "对促销敏感", "喜欢新品首发", "仅工作日可联系", "需要礼品包装", "企业采购客户", "价格敏感型", "已订阅会员通讯"]
CARRIERS = ["SF Express", "JD Logistics", "ZTO Express", "YTO Express", "Deppon Express"]
CARRIER_W = [22, 28, 22, 18, 10]
WAREHOUSES = ["Shanghai DC", "Beijing DC", "Guangzhou DC", "Chengdu DC", "Wuhan DC"]
WAREHOUSE_W = [30, 22, 22, 14, 12]
SHIP_STATUS = ["Delivered", "In transit", "Exception", "Returned"]
SHIP_STATUS_W = [78, 12, 6, 4]
PRIORITIES = ["Standard", "Express", "Next-day"]
PRIORITY_W = [70, 22, 8]

ORDERS_FIELDS = ["order_id", "order_date", "order_month", "region", "channel", "customer_name", "product_category", "quantity", "unit_price", "discount", "amount", "payment_status", "sales_rep"]


def pick(values, weights):
    return R.choices(values, weights=weights, k=1)[0]


def chinese_name():
    return pick(SURNAMES, [1] * len(SURNAMES)) + pick(GIVEN, [1] * len(GIVEN))


def english_name():
    return pick(FIRST_NAMES, [1] * len(FIRST_NAMES)) + " " + pick(LAST_NAMES, [1] * len(LAST_NAMES))


def order_row(order_id, d, previous=None):
    if previous is not None:
        return list(previous)
    month = d.strftime("%Y-%m")
    region = pick(REGIONS, REGION_W)
    channel = pick(CHANNELS, CHANNEL_W)
    category = pick(CATEGORIES, CATEGORY_W)
    quantity = R.choices([1, 2, 3, 4, 5, 6], weights=[48, 25, 14, 7, 4, 2], k=1)[0]
    price_ranges = {"Electronics": (199, 3299), "Home & living": (39, 599), "Beauty & care": (59, 899), "Fashion & bags": (89, 1299), "Fresh food": (19, 299), "Baby & toys": (39, 799)}
    lo, hi = price_ranges[category]
    unit_price = round(R.uniform(lo, hi), 2)
    discount = R.choices([0, 0.05, 0.1, 0.15, 0.2, 0.3], weights=[38, 16, 20, 12, 10, 4], k=1)[0]
    amount = round(quantity * unit_price * (1 - discount), 2)
    status = pick(PAY_STATUS, PAY_W)
    rep = pick(SALES_REPS, [1] * len(SALES_REPS))
    customer = english_name()
    # Deliberate missingness for the profiling demo.
    if R.random() < 0.022:
        customer = ""
    if R.random() < 0.012:
        discount = ""
    if R.random() < 0.008:
        status = ""
    if R.random() < 0.045:
        rep = ""
    if R.random() < 0.004:
        channel = ""
    if R.random() < 0.003:
        region = ""
    row = [str(order_id), d.isoformat(), month, region, channel, customer, category, str(quantity), f"{unit_price:.2f}", ("" if discount == "" else f"{discount:.2f}"), f"{amount:.2f}", status, rep]
    return row


def write_orders(path, count, quarter=None, start_id=100000, duplicates=0, malformed=0, previous_pool=None, step=0):
    """Write one orders CSV. For quarter=None use a date spread across 2025."""
    rows = []
    base_count = count - duplicates
    pool = previous_pool if previous_pool is not None else []
    outlier_positions = set(R.sample(range(base_count), max(1, base_count // 2200)))
    for i in range(base_count):
        if quarter:
            start = date(2025, (quarter - 1) * 3 + 1, 1)
            span = 90
        else:
            start = date(2025, 1, 1)
            span = 365
        d = start + timedelta(days=R.randrange(span))
        row = order_row(start_id + i, d)
        if i in outlier_positions:
            row[10] = f"{R.uniform(80000, 240000):.2f}"
        rows.append(row)
    # Exact duplicate rows: some copied within this file, some from a previous file.
    for j in range(duplicates):
        if pool and R.random() < 0.55:
            src = list(R.choice(pool))
        else:
            src = list(R.choice(rows[:base_count]))
        rows.append(src)
    # Sample pool for future quarters (base rows only, distinct).
    new_pool = [list(r) for r in R.sample(rows[:base_count], min(800, base_count))]
    bad_lines = []
    for k in range(malformed):
        fake_id = 990000 + start_id + k
        bad_lines.append(f"{fake_id},2025-0{(quarter or (k % 9) + 1)}-15,2025-0{(quarter or (k % 9) + 1)},East China,Tmall,Bad row test,Electronics,1,299.00,0,299.00,Paid,System import,EXTRA_COLUMN_{k + 1},EXTRA_{k + 1}")
    bad_positions = sorted(R.sample(range(100, max(101, count - 100)), malformed)) if malformed else []
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(ORDERS_FIELDS)
        b = 0
        for idx, row in enumerate(rows):
            if b < len(bad_positions) and idx == bad_positions[b]:
                f.write(bad_lines[b] + "\n")
                b += 1
            w.writerow(row)
        while b < len(bad_positions):
            f.write(bad_lines[b] + "\n")
            b += 1
    return new_pool


def generate_orders():
    print("Generating orders (3 x 40,000 rows, dirty CSV) ...")
    OUT.mkdir(parents=True, exist_ok=True)
    pool = []
    for q in (1, 2, 3):
        pool = write_orders(OUT / f"orders_2025Q{q}.csv", 40000, quarter=q, start_id=q * 200000, duplicates=100, malformed=4, previous_pool=pool)


def generate_events():
    print("Generating events.jsonl (30,000 rows) ...")
    n = 30000
    base_time = datetime(2025, 11, 1, 0, 0, 0)
    with open(OUT / "events.jsonl", "w", encoding="utf-8", newline="\n") as f:
        for i in range(n):
            event = pick(EVENTS, EVENT_W)
            t = base_time + timedelta(seconds=R.randrange(12 * 24 * 3600))
            revenue = round(R.uniform(59, 3999), 2) if event == "purchase" else 0.0
            duration = "" if R.random() < 0.01 else R.randint(180, 180000) if event == "page_view" else R.randint(400, 900000)
            city = "" if R.random() < 0.016 else pick(CITIES_EVENT, [1] * len(CITIES_EVENT))
            obj = {
                "event_id": 500000 + i,
                "user_id": "U" + str(R.randint(100000, 999999)),
                "event": event,
                "event_time": t.strftime("%Y-%m-%d %H:%M:%S"),
                "device": pick(DEVICES, DEVICE_W),
                "city": city,
                "duration_ms": duration,
                "revenue": revenue,
                "experiment_group": pick(EXPERIMENTS, [34, 33, 33]),
            }
            f.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")


def generate_xlsx():
    print("Generating regional_sales_2025.xlsx (3 sheets x 4,000 rows) ...")
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    wb.remove(wb.active)
    fields = ["order_date", "order_month", "region", "city", "product_line", "manager", "units", "revenue", "cost", "gross_margin", "deal_stage"]
    sheet_regions = [("East China", ["Shanghai", "Hangzhou", "Nanjing", "Suzhou", "Ningbo", "Hefei"]), ("North China", ["Beijing", "Tianjin", "Qingdao", "Jinan", "Shijiazhuang", "Taiyuan"]), ("South China", ["Guangzhou", "Shenzhen", "Xiamen", "Fuzhou", "Nanning", "Haikou"])]
    header_fill = PatternFill("solid", fgColor="143A2E")
    header_font = Font(color="FFFFFF", bold=True, size=11)
    for sheet_name, cities in sheet_regions:
        ws = wb.create_sheet(sheet_name)
        ws.append(fields)
        for col_idx in range(1, len(fields) + 1):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(vertical="center")
            ws.column_dimensions[get_column_letter(col_idx)].width = 16
        ws.freeze_panes = "A2"
        for i in range(4000):
            d = date(2025, 1, 1) + timedelta(days=R.randrange(365))
            line = pick(PRODUCT_LINES, [34, 24, 22, 20])
            units = R.randint(1, 48)
            unit_price = {"Smart hardware": R.uniform(680, 2800), "Cloud services": R.uniform(800, 4200), "Enterprise software": R.uniform(1200, 6800), "Accessories & consumables": R.uniform(60, 480)}[line]
            revenue = round(units * unit_price, 2)
            cost = round(revenue * R.uniform(0.42, 0.76), 2)
            margin = round((revenue - cost) / revenue, 4) if revenue else None
            manager = "" if R.random() < 0.03 else pick(SALES_REPS, [1] * len(SALES_REPS))
            stage = pick(["Won", "In progress", "Lost"], [70, 18, 12])
            if R.random() < 0.01:
                cost = None
                margin = None
            ws.append([d, d.strftime("%Y-%m"), sheet_name, R.choice(cities), line, manager, units, revenue, cost, margin, stage])
        ws.auto_filter.ref = "A1:K4001"
    wb.save(OUT / "regional_sales_2025.xlsx")


def generate_gbk():
    print("Generating customers_gbk.csv (3,200 rows, GBK encoded) ...")
    fields = ["customer_id", "name", "gender", "age", "city", "member_level", "registered_at", "phone", "total_spend", "preferred_channel", "note"]
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(fields)
    reg_start = date(2022, 1, 1)
    for i in range(3200):
        age = "" if R.random() < 0.02 else str(R.randint(18, 68))
        spend = "" if R.random() < 0.04 else f"{R.uniform(120, 48000):.2f}"
        note = "" if R.random() < 0.44 else R.choice(NOTE_POOL)
        w.writerow([
            "C" + str(10000 + i),
            chinese_name(),
            R.choices(["男", "女"], weights=[47, 53], k=1)[0],
            age,
            pick(CITIES_CN, CITY_WEIGHTS),
            pick(MEMBER_LEVELS, MEMBER_W),
            (reg_start + timedelta(days=R.randrange(1200))).isoformat(),
            "138****" + str(R.randint(1000, 9999)),
            spend,
            "" if R.random() < 0.02 else pick(PREF_CHANNELS, PREF_W),
            note,
        ])
    data = buf.getvalue().encode("gbk")
    (OUT / "customers_gbk.csv").write_bytes(data)


def generate_parquet():
    print("Generating shipments.parquet (120,000 rows) ...")
    try:
        import pyarrow as pa
        import pyarrow.parquet as pq
    except ImportError:
        print("pyarrow is missing; skipping shipments.parquet. Install with: python -m pip install --target scripts/.pydeps pyarrow")
        return
    n = 120000
    ship_ids = list(range(700000, 700000 + n))
    start = date(2025, 10, 1)
    dates = [start + timedelta(days=R.randrange(82)) for _ in range(n)]
    regions = [pick(REGIONS, REGION_W) for _ in range(n)]
    warehouses = [pick(WAREHOUSES, WAREHOUSE_W) for _ in range(n)]
    carriers = [pick(CARRIERS, CARRIER_W) for _ in range(n)]
    dest = [pick(CITIES, CITY_WEIGHTS) for _ in range(n)]
    weights = [round(R.uniform(0.2, 28), 2) for _ in range(n)]
    days = [R.randint(1, 9) for _ in range(n)]
    status = [pick(SHIP_STATUS, SHIP_STATUS_W) for _ in range(n)]
    delays = [False] * n
    for i in range(n):
        if R.random() < 0.01:
            weights[i] = None
        if R.random() < 0.02:
            days[i] = None
        if R.random() < 0.008:
            dest[i] = None
        if status[i] == "Exception" or (days[i] is not None and days[i] >= 7):
            delays[i] = True
        if status[i] == "Returned":
            delays[i] = True
    fees = []
    for i in range(n):
        w = weights[i] if weights[i] is not None else 2.0
        fee = round(8 + w * R.uniform(1.8, 4.2) + (days[i] or 3) * R.uniform(0.6, 2.0), 2)
        if i % 900 == 0:
            fee = round(fee * R.uniform(7, 14), 2)
        fees.append(fee)
    insured = [R.random() < 0.23 for _ in range(n)]
    priorities = [pick(PRIORITIES, PRIORITY_W) for _ in range(n)]
    table = pa.table({
        "shipment_id": pa.array(ship_ids, type=pa.int64()),
        "ship_date": pa.array(dates, type=pa.date32()),
        "region": pa.array(regions, type=pa.string()),
        "warehouse": pa.array(warehouses, type=pa.string()),
        "carrier": pa.array(carriers, type=pa.string()),
        "destination_city": pa.array(dest, type=pa.string()),
        "weight_kg": pa.array(weights, type=pa.float64()),
        "freight_fee": pa.array(fees, type=pa.float64()),
        "delivery_days": pa.array(days, type=pa.int32()),
        "status": pa.array(status, type=pa.string()),
        "is_delayed": pa.array(delays, type=pa.bool_()),
        "insured": pa.array(insured, type=pa.bool_()),
        "priority": pa.array(priorities, type=pa.string()),
    })
    pq.write_table(table, OUT / "shipments.parquet", compression="zstd", row_group_size=30000)


def generate_large(rows=1_000_000):
    print(f"Generating large/orders_1m.csv ({rows:,} rows) ...")
    large_dir = OUT / "large"
    large_dir.mkdir(parents=True, exist_ok=True)
    write_orders(large_dir / "orders_1m.csv", rows, quarter=None, start_id=1000000, duplicates=300, malformed=20)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--large", action="store_true", help="also generate the 1,000,000-row stress file")
    parser.add_argument("--only-large", action="store_true")
    parser.add_argument("--large-rows", type=int, default=1_000_000, help="row count for the stress CSV (default 1,000,000)")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    if not args.only_large:
        generate_orders()
        generate_events()
        generate_xlsx()
        generate_gbk()
        generate_parquet()
    if args.large or args.only_large:
        generate_large(args.large_rows)
    print("Done. Files in", OUT)
    for p in sorted(OUT.glob("*")):
        if p.is_file():
            print(f"  {p.name:32s} {p.stat().st_size / 1024 / 1024:6.2f} MB")


if __name__ == "__main__":
    main()
