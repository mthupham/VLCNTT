from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from apscheduler.schedulers.background import BackgroundScheduler

from train import run_training
from predictor import predict_72h_and_insights

scheduler = BackgroundScheduler(timezone="Asia/Ho_Chi_Minh")


def scheduled_retrain():
    try:
        res = run_training()
        print(f"[Scheduler] Retrain thành công: {res}")
    except Exception as e:
        print(f"[Scheduler] Lỗi khi retrain: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Tự động train lại mỗi ngày lúc 03:00 sáng
    scheduler.add_job(scheduled_retrain, "cron", hour=3, minute=0)
    scheduler.start()
    yield
    scheduler.shutdown()


app = FastAPI(title="VLCNTT Climate Insight ML Service", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check():
    return {"status": "ok"}


@app.post("/retrain")
def trigger_retrain():
    """Endpoint cho phép ép train lại ngay lập tức khi cần"""
    try:
        return run_training()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/predict-72h")
def get_forecast_72h():
    """Endpoint chính để Node-RED gọi định kỳ mỗi 1 giờ"""
    try:
        return predict_72h_and_insights()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))