import os
import time
import joblib
import requests
import numpy as np
import pandas as pd
from dotenv import load_dotenv
from train import MODEL_PATH, build_thermal_features, run_training, fetch_supabase_data

load_dotenv()

LATITUDE = float(os.getenv("LATITUDE", 10.8231))
LONGITUDE = float(os.getenv("LONGITUDE", 106.6297))
DI_THRESHOLD = float(os.getenv("DI_THRESHOLD", 75.0))

# Bộ nhớ đệm (Cache) trong RAM để tránh spam Open-Meteo trên IP dùng chung của Render
_WEATHER_CACHE = {
    "data": None,
    "expires_at": 0.0,
    "source": None
}
CACHE_TTL_SECONDS = 3600  # Cache thời tiết trong 1 tiếng


def _fetch_from_open_meteo() -> pd.DataFrame:
    url = "https://api.open-meteo.com/v1/forecast"
    params = {
        "latitude": LATITUDE,
        "longitude": LONGITUDE,
        "hourly": "temperature_2m,relative_humidity_2m",
        "timezone": "Asia/Ho_Chi_Minh",
        "past_hours": 3,
        "forecast_hours": 72,
    }
    headers = {"User-Agent": "AeroSense-IoT-StudentProject/1.0"}
    resp = requests.get(url, params=params, headers=headers, timeout=10)
    resp.raise_for_status()
    hourly = resp.json()["hourly"]

    return pd.DataFrame({
        "timestamp": pd.to_datetime(hourly["time"]),
        "temp_out": hourly["temperature_2m"],
        "hump_out": hourly["relative_humidity_2m"],
    }).set_index("timestamp")


def _generate_fallback_weather() -> pd.DataFrame:
    """Dự phòng khi Open-Meteo chặn IP Render (429): Nội suy 75h từ nhiệt độ thực tế gần nhất trên Supabase"""
    try:
        recent_df = fetch_supabase_data(limit=24)
        base_temp = float(recent_df["temp_out"].mean())
    except Exception:
        base_temp = 30.0  # Giá trị trung bình TP.HCM nếu không kéo được Supabase

    now_vn = pd.Timestamp.now(tz="Asia/Ho_Chi_Minh").tz_localize(None).floor("h")
    # Tạo 3h quá khứ + 72h tương lai = 75 mốc giờ
    timestamps = pd.date_range(start=now_vn - pd.Timedelta(hours=3), periods=75, freq="1h")
    
    # Mô phỏng chu kỳ nhiệt độ ngày/đêm (đỉnh nóng ~14h, mát nhất ~4h sáng)
    hours = timestamps.hour
    temp_out_sim = base_temp + 3.5 * np.sin(2 * np.pi * (hours - 8) / 24.0)
    hump_out_sim = 72.0 - 12.0 * np.sin(2 * np.pi * (hours - 8) / 24.0)

    return pd.DataFrame({
        "timestamp": timestamps,
        "temp_out": np.round(temp_out_sim, 1),
        "hump_out": np.round(hump_out_sim, 0),
    }).set_index("timestamp")


def get_weather_72h() -> tuple[pd.DataFrame, str]:
    now = time.time()
    # 1. Trả về ngay từ Cache nếu còn hạn 1 giờ
    if _WEATHER_CACHE["data"] is not None and now < _WEATHER_CACHE["expires_at"]:
        return _WEATHER_CACHE["data"], _WEATHER_CACHE["source"]

    # 2. Thử gọi Open-Meteo
    try:
        df_weather = _fetch_from_open_meteo()
        source = "open-meteo"
        ttl = CACHE_TTL_SECONDS
    except Exception as e:
        print(f"[Warning] Open-Meteo lỗi ({e}) -> Chuyển sang chế độ dự phòng (Fallback).")
        # Nếu trước đó đã từng có cache cũ, ưu tiên dùng tạm cache cũ nếu chưa quá 6 tiếng
        if _WEATHER_CACHE["data"] is not None and now < (_WEATHER_CACHE["expires_at"] + 18000):
            return _WEATHER_CACHE["data"], "open-meteo-stale-cache"
        
        df_weather = _generate_fallback_weather()
        source = "thermal-cycle-fallback"
        ttl = 900  # Thử gọi lại Open-Meteo sau 15 phút

    _WEATHER_CACHE["data"] = df_weather
    _WEATHER_CACHE["expires_at"] = now + ttl
    _WEATHER_CACHE["source"] = source
    return df_weather, source


def calculate_discomfort_index(temp_c: pd.Series, humidity_pct: pd.Series) -> pd.Series:
    return 0.81 * temp_c + 0.01 * humidity_pct * (0.99 * temp_c - 14.3) + 46.3


def predict_72h_and_insights() -> dict:
    if not os.path.exists(MODEL_PATH):
        run_training()

    artifact = joblib.load(MODEL_PATH)
    model_temp = artifact["model_temp"]
    model_hump = artifact["model_hump"]

    # 1. Lấy dữ liệu thời tiết (có Cache & Fallback chống lỗi 429)
    weather_df, weather_source = get_weather_72h()
    X_weather = build_thermal_features(weather_df["temp_out"])

    X_future = X_weather.iloc[3:].copy()
    future_weather = weather_df.iloc[3:].copy()

    # 2. Dự đoán nhiệt độ & độ ẩm tự nhiên trong phòng
    pred_temp = np.round(model_temp.predict(X_future), 1)
    pred_hump = np.clip(np.round(model_hump.predict(X_future), 0), 30, 99)

    forecast_df = pd.DataFrame({
        "timestamp": X_future.index,
        "temp_out": future_weather["temp_out"].values,
        "pred_temp_in": pred_temp,
        "pred_hump_in": pred_hump,
    })

    # 3. Tính Discomfort Index & Gom khung giờ khuyến nghị bật điều hòa
    forecast_df["di"] = np.round(
        calculate_discomfort_index(forecast_df["pred_temp_in"], forecast_df["pred_hump_in"]), 1
    )

    s = forecast_df["di"] >= DI_THRESHOLD
    forecast_df["need_ac"] = s | (s.shift(1, fill_value=False) & s.shift(-1, fill_value=False))
    forecast_df["block_id"] = (forecast_df["need_ac"] != forecast_df["need_ac"].shift()).cumsum()

    ac_schedules = []
    for _, group in forecast_df[forecast_df["need_ac"]].groupby("block_id"):
        if len(group) < 2:
            continue

        start_dt = group["timestamp"].iloc[0]
        end_dt = group["timestamp"].iloc[-1] + pd.Timedelta(hours=1)
        max_di = float(group["di"].max())
        peak_row = group.loc[group["di"].idxmax()]
        avg_hump = float(group["pred_hump_in"].mean())

        if max_di >= 78.0:
            mode = "Cool 25-26°C (Bật sớm 30p trước giờ đỉnh)"
            severity = "high"
        elif avg_hump >= 72.0:
            mode = "Dry (Hút ẩm) hoặc Cool 27°C"
            severity = "medium"
        else:
            mode = "Cool 26-27°C + Quạt đảo gió"
            severity = "moderate"

        ac_schedules.append({
            "date": start_dt.strftime("%Y-%m-%d"),
            "start_time": start_dt.strftime("%H:%M"),
            "end_time": end_dt.strftime("%H:%M"),
            "duration_hours": int(len(group)),
            "peak_time": peak_row["timestamp"].strftime("%H:%M"),
            "peak_temp_in": float(peak_row["pred_temp_in"]),
            "peak_hump_in": int(peak_row["pred_hump_in"]),
            "max_di": max_di,
            "recommended_mode": mode,
            "severity": severity,
        })

    forecast_df["timestamp"] = forecast_df["timestamp"].dt.strftime("%Y-%m-%d %H:%M")

    return {
        "model_meta": {
            "trained_at": artifact["trained_at"],
            "samples_used": artifact["samples_used"],
            "di_threshold": DI_THRESHOLD,
            "weather_source": weather_source,
        },
        "ac_recommendations": ac_schedules,
        "hourly_forecast": forecast_df.to_dict(orient="records"),
    }