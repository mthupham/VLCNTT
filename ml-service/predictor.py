import os
import joblib
import requests
import numpy as np
import pandas as pd
from dotenv import load_dotenv
from train import MODEL_PATH, build_thermal_features, run_training

load_dotenv()

LATITUDE = float(os.getenv("LATITUDE", 10.8231))
LONGITUDE = float(os.getenv("LONGITUDE", 106.6297))
DI_THRESHOLD = float(os.getenv("DI_THRESHOLD", 75.0))


def fetch_open_meteo_72h() -> pd.DataFrame:
    """Lấy 3h quá khứ + 72h tương lai từ Open-Meteo (miễn phí, không cần API key)"""
    url = "https://api.open-meteo.com/v1/forecast"
    params = {
        "latitude": LATITUDE,
        "longitude": LONGITUDE,
        "hourly": "temperature_2m,relative_humidity_2m",
        "timezone": "Asia/Ho_Chi_Minh",
        "past_hours": 3,
        "forecast_hours": 72,
    }
    resp = requests.get(url, params=params, timeout=10)
    resp.raise_for_status()
    hourly = resp.json()["hourly"]

    df_weather = pd.DataFrame({
        "timestamp": pd.to_datetime(hourly["time"]),
        "temp_out": hourly["temperature_2m"],
        "hum_out": hourly["relative_humidity_2m"],
    }).set_index("timestamp")

    return df_weather


def calculate_discomfort_index(temp_c: pd.Series, humidity_pct: pd.Series) -> pd.Series:
    return 0.81 * temp_c + 0.01 * humidity_pct * (0.99 * temp_c - 14.3) + 46.3


def predict_72h_and_insights() -> dict:
    # Nếu chưa có file model thì tự động chạy train lần đầu
    if not os.path.exists(MODEL_PATH):
        run_training()

    artifact = joblib.load(MODEL_PATH)
    model_temp = artifact["model_temp"]
    model_hump = artifact["model_hump"]

    # 1. Lấy dự báo thời tiết ngoài trời (3h quá khứ + 72h tương lai)
    weather_df = fetch_open_meteo_72h()
    X_weather = build_thermal_features(weather_df["temp_out"])

    # Bỏ 3 dòng đầu tiên (do dùng để tạo lag), giữ lại đúng 72 giờ tương lai
    X_future = X_weather.iloc[3:].copy()
    future_weather = weather_df.iloc[3:].copy()

    # 2. Dự đoán nhiệt độ & độ ẩm tự nhiên trong phòng
    pred_temp = np.round(model_temp.predict(X_future), 1)
    pred_hump = np.clip(np.round(model_hump.predict(X_future), 0), 30, 99)

    forecast_df = pd.DataFrame({
        "timestamp": X_future.index,
        "temp_out": future_weather["temp_out"].values,
        "pred_temp_in": pred_temp,
        "pred_hum_in": pred_hump,
    })

    # 3. Tính Discomfort Index & Gom khung giờ khuyến nghị bật điều hòa
    forecast_df["di"] = np.round(
        calculate_discomfort_index(forecast_df["pred_temp_in"], forecast_df["pred_hum_in"]), 1
    )

    s = forecast_df["di"] >= DI_THRESHOLD
    # Nối liền nếu ở giữa 2 giờ bật máy lạnh chỉ có 1 giờ nghỉ
    forecast_df["need_ac"] = s | (s.shift(1, fill_value=False) & s.shift(-1, fill_value=False))
    forecast_df["block_id"] = (forecast_df["need_ac"] != forecast_df["need_ac"].shift()).cumsum()

    ac_schedules = []
    for _, group in forecast_df[forecast_df["need_ac"]].groupby("block_id"):
        if len(group) < 2:
            continue  # Bỏ qua nhiễu cục bộ chỉ kéo dài 1 giờ

        start_dt = group["timestamp"].iloc[0]
        end_dt = group["timestamp"].iloc[-1] + pd.Timedelta(hours=1)
        max_di = float(group["di"].max())
        peak_row = group.loc[group["di"].idxmax()]
        avg_hump = float(group["pred_hum_in"].mean())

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
            "peak_hum_in": int(peak_row["pred_hum_in"]),
            "max_di": max_di,
            "recommended_mode": mode,
            "severity": severity,
        })

    # Định dạng timestamp thành chuỗi ISO để trả về JSON sạch
    forecast_df["timestamp"] = forecast_df["timestamp"].dt.strftime("%Y-%m-%d %H:%M")

    return {
        "model_meta": {
            "trained_at": artifact["trained_at"],
            "samples_used": artifact["samples_used"],
            "di_threshold": DI_THRESHOLD,
        },
        "ac_recommendations": ac_schedules,
        "hourly_forecast": forecast_df.to_dict(orient="records"),
    }