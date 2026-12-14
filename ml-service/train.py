import os
import joblib
import numpy as np
import pandas as pd
from dotenv import load_dotenv
from supabase import create_client, Client
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")
SUPABASE_TABLE = os.getenv("SUPABASE_TABLE", "sensor_logs")
MODEL_PATH = os.path.join(os.path.dirname(__file__), "models", "thermal_model.joblib")


def fetch_supabase_data(limit: int = 3000) -> pd.DataFrame:
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise ValueError("Thiếu SUPABASE_URL hoặc SUPABASE_KEY trong file .env")

    supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)
    response = (
        supabase.table(SUPABASE_TABLE)
        .select("created_at, temp_in, temp_out, hum_in")
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )

    if not response.data:
        raise ValueError("Bảng Supabase chưa có dữ liệu.")

    df = pd.DataFrame(response.data)
    df["timestamp"] = pd.to_datetime(df["created_at"])
    # Chuyển về múi giờ VN (+7) nếu lưu UTC
    if df["timestamp"].dt.tz is not None:
        df["timestamp"] = df["timestamp"].dt.tz_convert("Asia/Ho_Chi_Minh").dt.tz_localize(None)

    df = df.sort_values("timestamp").set_index("timestamp")
    return df[["temp_in", "temp_out", "hum_in"]].astype(float)


def build_thermal_features(temp_out_series: pd.Series) -> pd.DataFrame:
    """Tạo đặc trưng độ trễ truyền nhiệt qua tường (0-3h) và chu kỳ ngày đêm"""
    X = pd.DataFrame(index=temp_out_series.index)
    for lag in [0, 1, 2, 3]:
        X[f"temp_out_lag_{lag}"] = temp_out_series.shift(lag)

    hour = temp_out_series.index.hour
    X["hour_sin"] = np.sin(2 * np.pi * hour / 24.0)
    X["hour_cos"] = np.cos(2 * np.pi * hour / 24.0)
    return X


def run_training() -> dict:
    raw_df = fetch_supabase_data(limit=3000)

    # 1. Gom về khung 1 giờ (1h) và nội suy khoảng trống ngắn
    df = raw_df.resample("1h").mean()
    df["temp_out_clean"] = df["temp_out"].interpolate(method="time", limit=3)

    # Khử nhiễu nhảy bậc của cảm biến DHT11 bằng trung vị trượt 3 giờ
    df["temp_in_clean"] = df["temp_in"].rolling(window=3, min_periods=1, center=True).median()
    df["hum_in_clean"] = df["hum_in"].rolling(window=3, min_periods=1, center=True).median()

    # 2. Tự động nhận diện & loại bỏ giờ bật máy lạnh (Infer AC State)
    temp_drop = df["temp_in_clean"].diff()
    is_ac_on = (
        ((df["temp_out_clean"] - df["temp_in_clean"]) > 3.5) & (df["hum_in_clean"] < 65.0)
    ) | (temp_drop <= -1.5)

    df["natural_temp_in"] = df["temp_in_clean"].mask(is_ac_on)
    df["natural_hum_in"] = df["hum_in_clean"].mask(is_ac_on)

    # 3. Chuẩn bị tập huấn luyện
    X_all = build_thermal_features(df["temp_out_clean"])
    valid_mask = (
        df["natural_temp_in"].notna()
        & df["natural_hum_in"].notna()
        & X_all.notna().all(axis=1)
    )

    X_train = X_all[valid_mask]
    y_temp = df.loc[valid_mask, "natural_temp_in"]
    y_hump = df.loc[valid_mask, "natural_hum_in"]

    if len(X_train) < 10:
        raise ValueError(f"Dữ liệu tự nhiên quá ít ({len(X_train)} giờ), cần tối thiểu 10 giờ để train.")

    # 4. Huấn luyện Ridge Regression (chống overfitting cho dữ liệu ít)
    model_temp = make_pipeline(StandardScaler(), Ridge(alpha=10.0))
    model_hump = make_pipeline(StandardScaler(), Ridge(alpha=10.0))

    model_temp.fit(X_train, y_temp)
    model_hump.fit(X_train, y_hump)

    # 5. Lưu model ra đĩa
    os.makedirs(os.path.dirname(MODEL_PATH), exist_ok=True)
    artifact = {
        "model_temp": model_temp,
        "model_hump": model_hump,
        "trained_at": pd.Timestamp.now(tz="Asia/Ho_Chi_Minh").isoformat(),
        "samples_used": int(len(X_train)),
        "ac_hours_filtered": int(is_ac_on.sum()),
    }
    joblib.dump(artifact, MODEL_PATH)

    return {
        "status": "success",
        "trained_at": artifact["trained_at"],
        "samples_used": artifact["samples_used"],
        "ac_hours_filtered": artifact["ac_hours_filtered"],
    }


if __name__ == "__main__":
    print(run_training())