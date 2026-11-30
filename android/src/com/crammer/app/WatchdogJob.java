package com.crammer.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * Safety net: every 15 minutes (the shortest Android allows) check the stream is still running and
 * restart it if the system stopped it. Also refreshes the widgets so they show their true state.
 */
public class WatchdogJob extends JobService {
    private static final int JOB_ID = 7;

    static void schedule(Context c) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null || js.getPendingJob(JOB_ID) != null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, WatchdogJob.class))
                .setPeriodic(15 * 60 * 1000L)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build();
        try {
            js.schedule(job);
        } catch (RuntimeException ignored) {
            // scheduling is best-effort
        }
    }

    static void cancel(Context c) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js != null) js.cancel(JOB_ID);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        if (Prefs.widgetIds(this).length > 0) {
            PriceService.start(this);
            PriceWidgetProvider.renderAll(this);
        } else {
            cancel(this);
        }
        return false; // nothing left running on this job's thread
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
